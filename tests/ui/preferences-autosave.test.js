import { createContext, runInContext } from 'node:vm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMainPage } from '../../src/ui/page.js';
import { getI18nCode } from '../../src/ui/scripts/i18n.js';
import { getSettingsCode } from '../../src/ui/scripts/settings.js';
import { handleGetSettings } from '../../src/api/settings.js';

const html = await (await createMainPage()).text();
const reply = (data, ok = true) => ({ ok, json: async () => data });

function deferred() {
	let resolve;
	let reject;
	const promise = new Promise((yes, no) => {
		resolve = yes;
		reject = no;
	});
	return { promise, resolve, reject };
}

function createHarness({ settings = { jwtExpiryDays: 30, maxBackups: 100, defaultExportFormat: 'json' }, fetchImpl } = {}) {
	const elements = new Map();
	for (const match of html.matchAll(/<(?:input|select|p)\b([^>]*\bid="([^"]+)"[^>]*)>/g)) {
		const attributes = Object.fromEntries([...match[1].matchAll(/([\w-]+)="([^"]*)"/g)].map((a) => [a[1], a[2]]));
		const dataset = {};
		for (const [attrName, attrValue] of Object.entries(attributes)) {
			if (attrName.startsWith('data-')) {
				const key = attrName.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
				dataset[key] = attrValue;
			}
		}
		const strippedKeyValues = match[1].replace(/[\w-]+="[^"]*"/g, ' ');
		elements.set(match[2], {
			attributes,
			dataset,
			checked: Object.hasOwn(attributes, 'checked') || /(?:^|\s)checked(?=\s|\/|$)/i.test(strippedKeyValues),
			value: attributes.value || '',
			textContent: '',
			className: attributes.class || '',
			style: {},
			setAttribute(name, value) {
				const normalizedName = String(name).toLowerCase();
				const normalizedValue = String(value);
				this.attributes[normalizedName] = normalizedValue;
				if (normalizedName.startsWith('data-')) {
					const key = normalizedName.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
					this.dataset[key] = normalizedValue;
				}
			},
		});
	}
	const fetch = vi.fn(async (url, options) => {
		if (fetchImpl) {
			return fetchImpl(url, options, settings);
		}
		if (options?.method === 'POST') {
			Object.assign(settings, JSON.parse(options.body));
			return reply({ success: true, settings: { ...settings } });
		}
		return reply({ ...settings });
	});
	const storage = new Map();
	const context = createContext({
		document: {
			documentElement: { setAttribute: vi.fn() },
			getElementById: (id) => elements.get(id),
			querySelectorAll: () => [],
		},
		navigator: { language: 'zh-CN' },
		localStorage: { getItem: (key) => storage.get(key) || null, setItem: (key, value) => storage.set(key, value) },
		authenticatedFetch: fetch,
		getOTPAnimationMode: () => 'none',
		showCenterToast: vi.fn(),
		Date,
		setTimeout,
		clearTimeout,
	});
	runInContext(getI18nCode() + getSettingsCode(), context);
	const event = (id, name) => runInContext(elements.get(id).attributes[name], context);
	return {
		api: context,
		settings,
		storage,
		fetch,
		elements,
		input(id, value) {
			elements.get(id).value = String(value);
			event(id, 'oninput');
		},
		blur: (id) => event(id, 'onblur'),
		enter(id) {
			context.event = { key: 'Enter', preventDefault: vi.fn() };
			return event(id, 'onkeydown');
		},
		posts: () => fetch.mock.calls.filter(([, options]) => options?.method === 'POST').map(([, options]) => JSON.parse(options.body)),
	};
}

describe('numeric preference autosave', () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());

	it('saves the completed input after a short pause without save buttons', async () => {
		const h = createHarness();
		await h.api.loadPreferences();
		expect(html).not.toMatch(/<button\b[^>]*onclick="save(?:JwtExpiryDays|MaxBackups)\(\)"/);
		h.input('settingsJwtExpiryDays', '4');
		await vi.advanceTimersByTimeAsync(250);
		h.input('settingsJwtExpiryDays', '45');
		await vi.advanceTimersByTimeAsync(499);
		expect(h.posts()).toEqual([]);
		await vi.advanceTimersByTimeAsync(1);
		expect(h.posts()).toEqual([{ jwtExpiryDays: 45 }]);
		expect(h.settings.jwtExpiryDays).toBe(45);
		expect(h.elements.get('settingsJwtExpiryResult').textContent).toBe('已保存，下次登录生效');
	});

	it('flushes on blur or Enter once and supports zero as unlimited backups', async () => {
		const h = createHarness();
		await h.api.loadPreferences();
		h.input('settingsJwtExpiryDays', '60');
		await h.blur('settingsJwtExpiryDays');
		h.input('settingsMaxBackups', '0');
		const savingBackups = h.enter('settingsMaxBackups');
		await vi.advanceTimersByTimeAsync(1100);
		await savingBackups;
		expect(h.posts()).toEqual([{ jwtExpiryDays: 60 }, { maxBackups: 0 }]);
		expect(h.api.event.preventDefault).toHaveBeenCalledOnce();
		expect(h.elements.get('settingsMaxBackupsResult').textContent).toBe('已保存，备份不限数量');
	});

	it('does not save untouched defaults or repeat an already confirmed value', async () => {
		const h = createHarness();
		await h.blur('settingsJwtExpiryDays');
		await h.api.loadPreferences();
		h.input('settingsJwtExpiryDays', '30');
		await vi.advanceTimersByTimeAsync(500);
		await h.blur('settingsJwtExpiryDays');
		expect(h.posts()).toEqual([]);
	});

	it('rejects empty, fractional and out-of-range drafts and clears the error when corrected', async () => {
		const h = createHarness();
		await h.api.loadPreferences();
		for (const [id, value] of [
			['settingsJwtExpiryDays', ''],
			['settingsJwtExpiryDays', '1.5'],
			['settingsJwtExpiryDays', '366'],
			['settingsMaxBackups', '-1'],
			['settingsMaxBackups', '1001'],
			['settingsMaxBackups', 'invalid'],
		]) {
			h.input(id, value);
			await vi.advanceTimersByTimeAsync(500);
			expect(h.elements.get(id).attributes['aria-invalid']).toBe('true');
		}
		expect(h.posts()).toEqual([]);
		h.input('settingsMaxBackups', '150');
		await vi.advanceTimersByTimeAsync(500);
		expect(h.posts()).toEqual([{ maxBackups: 150 }]);
		expect(h.elements.get('settingsMaxBackups').attributes['aria-invalid']).toBe('false');
		expect(h.elements.get('settingsMaxBackupsResult').className).toContain('success');
	});

	it('ignores a preference load that started before the user edited a value', async () => {
		const load = deferred();
		const h = createHarness({
			fetchImpl: (_url, options) => (options?.method === 'POST' ? reply({ success: true }) : load.promise),
		});
		const loading = h.api.loadPreferences();
		h.input('settingsJwtExpiryDays', '90');
		await vi.advanceTimersByTimeAsync(500);
		load.resolve(reply({ jwtExpiryDays: 30, maxBackups: 100 }));
		await loading;
		expect(h.elements.get('settingsJwtExpiryDays').value).toBe('90');
		expect(h.elements.get('settingsMaxBackups').value).toBe('100');
	});

	it('coalesces edits during an active save and ignores a load started while saving', async () => {
		const pending = [];
		const load = deferred();
		const h = createHarness({
			fetchImpl: (_url, options) => {
				if (options?.method !== 'POST') {
					return load.promise;
				}
				const save = deferred();
				pending.push(save);
				return save.promise;
			},
		});
		h.input('settingsJwtExpiryDays', '45');
		await vi.advanceTimersByTimeAsync(500);
		const loading = h.api.loadPreferences();
		h.input('settingsJwtExpiryDays', '46');
		await vi.advanceTimersByTimeAsync(500);
		h.input('settingsJwtExpiryDays', '47');
		await vi.advanceTimersByTimeAsync(500);
		expect(h.posts()).toEqual([{ jwtExpiryDays: 45 }]);
		pending[0].resolve(reply({ success: true }));
		await vi.advanceTimersByTimeAsync(1099);
		expect(h.posts()).toEqual([{ jwtExpiryDays: 45 }]);
		await vi.advanceTimersByTimeAsync(1);
		expect(h.posts()).toEqual([{ jwtExpiryDays: 45 }, { jwtExpiryDays: 47 }]);
		expect(h.elements.get('settingsJwtExpiryDays').value).toBe('47');
		expect(h.elements.get('settingsJwtExpiryResult').textContent).toBe('保存中…');
		pending[1].resolve(reply({ success: true }));
		await vi.advanceTimersByTimeAsync(0);
		load.resolve(reply({ jwtExpiryDays: 30, maxBackups: 100 }));
		await loading;
		expect(h.elements.get('settingsJwtExpiryDays').value).toBe('47');
		expect(h.elements.get('settingsJwtExpiryResult').className).toContain('success');
	});

	it('serializes both numeric controls and export-format writes without losing another field', async () => {
		const pending = [];
		const h = createHarness({
			fetchImpl: (_url, options, settings) => {
				const snapshot = { ...settings };
				const changes = JSON.parse(options.body);
				return new Promise((resolve) =>
					pending.push(() => {
						Object.assign(settings, snapshot, changes);
						resolve(reply({ success: true, settings: { ...settings } }));
					}),
				);
			},
		});
		h.input('settingsJwtExpiryDays', '60');
		const days = h.blur('settingsJwtExpiryDays');
		h.input('settingsMaxBackups', '7');
		const backups = h.blur('settingsMaxBackups');
		h.elements.get('settingsDefaultExportFormat').value = 'csv';
		const format = h.api.saveDefaultExportFormat();
		await vi.advanceTimersByTimeAsync(0);
		expect(h.posts()).toHaveLength(1);
		pending[0]();
		await vi.advanceTimersByTimeAsync(1099);
		expect(h.posts()).toHaveLength(1);
		await vi.advanceTimersByTimeAsync(1);
		expect(h.posts()).toHaveLength(2);
		pending[1]();
		await vi.advanceTimersByTimeAsync(1100);
		expect(h.posts()).toHaveLength(3);
		pending[2]();
		await Promise.all([days, backups, format]);
		expect(h.settings).toEqual({ jwtExpiryDays: 60, maxBackups: 7, defaultExportFormat: 'csv' });
	});

	it.each(['network', 'server'])('reports a %s failure and lets blur retry the unsaved value', async (failure) => {
		let fail = true;
		const h = createHarness({
			fetchImpl: (_url, options, settings) => {
				if (fail) {
					if (failure === 'network') {
						throw new Error('Connection lost');
					}
					return reply({ success: false, message: '暂时无法保存' }, false);
				}
				Object.assign(settings, JSON.parse(options.body));
				return reply({ success: true, settings });
			},
		});
		h.input('settingsMaxBackups', '80');
		await vi.advanceTimersByTimeAsync(500);
		expect(h.elements.get('settingsMaxBackupsResult').className).toContain('error');
		expect(h.elements.get('settingsMaxBackupsResult').textContent).toContain(failure === 'network' ? '未保存' : '暂时无法保存');
		fail = false;
		const retrying = h.blur('settingsMaxBackups');
		await vi.advanceTimersByTimeAsync(1099);
		expect(h.posts()).toHaveLength(1);
		await vi.advanceTimersByTimeAsync(1);
		await retrying;
		expect(h.settings.maxBackups).toBe(80);
		expect(h.posts()).toHaveLength(2);
		expect(h.elements.get('settingsMaxBackupsResult').className).toContain('success');
	});

	it.each(['numeric', 'export format'])('does not submit a discarded %s draft after the shared save wait', async (kind) => {
		const h = createHarness();
		await h.api.loadPreferences();
		h.input('settingsJwtExpiryDays', '60');
		await h.blur('settingsJwtExpiryDays');
		let saving;
		if (kind === 'numeric') {
			h.input('settingsMaxBackups', '7');
			saving = h.blur('settingsMaxBackups');
		} else {
			h.elements.get('settingsDefaultExportFormat').value = 'csv';
			saving = h.api.saveDefaultExportFormat();
		}
		await vi.advanceTimersByTimeAsync(1000);
		expect(h.posts()).toEqual([{ jwtExpiryDays: 60 }]);
		expect(h.api.hasUnsavedSettingsChanges()).toBe(true);
		h.api.discardSettingsDrafts();
		await vi.advanceTimersByTimeAsync(1100);
		await saving;
		expect(h.posts()).toEqual([{ jwtExpiryDays: 60 }]);
		expect(h.settings.maxBackups).toBe(100);
		expect(h.settings.defaultExportFormat).toBe('json');
		expect(h.api.hasUnsavedSettingsChanges()).toBe(false);
	});

	it('resends the original value if an intervening save lost its response', async () => {
		const lost = deferred();
		let first = true;
		const h = createHarness({
			fetchImpl: (_url, options, settings) => {
				if (!options) {
					return reply({ ...settings });
				}
				Object.assign(settings, JSON.parse(options.body));
				if (first) {
					first = false;
					return lost.promise;
				}
				return reply({ success: true, settings });
			},
		});
		await h.api.loadPreferences();
		h.input('settingsJwtExpiryDays', '45');
		await vi.advanceTimersByTimeAsync(500);
		h.input('settingsJwtExpiryDays', '30');
		await vi.advanceTimersByTimeAsync(500);
		lost.reject(new Error('Response lost after server saved'));
		await vi.advanceTimersByTimeAsync(1100);
		expect(h.posts()).toEqual([{ jwtExpiryDays: 45 }, { jwtExpiryDays: 30 }]);
		expect(h.settings.jwtExpiryDays).toBe(30);
	});

	it('restores automatically saved values in a fresh page session', async () => {
		const h = createHarness();
		h.input('settingsJwtExpiryDays', '120');
		h.input('settingsMaxBackups', '0');
		await vi.advanceTimersByTimeAsync(1600);
		const reloaded = createHarness({ settings: h.settings });
		await reloaded.api.loadPreferences();
		expect(reloaded.elements.get('settingsJwtExpiryDays').value).toBe('120');
		expect(reloaded.elements.get('settingsMaxBackups').value).toBe('0');
		expect(reloaded.posts()).toEqual([]);
	});
});

describe('SDK preference bridge', () => {
	it('validates the whole patch before applying local settings and reports remote language failures honestly', async () => {
		const h = createHarness({
			fetchImpl: async () => {
				throw new Error('network unavailable');
			},
		});
		h.api.applyTheme = vi.fn();
		expect(await h.api.setThemePublicPreferences({ theme: 'dark', unknown: true })).toMatchObject({ status: 'rejected' });
		expect(h.storage.has('theme')).toBe(false);
		expect(await h.api.setThemePublicPreferences({ language: 'en' })).toEqual({ status: 'unknown', reason: 'language-local-only' });
		expect(h.api.getLanguage()).toBe('en');
	});

	it('does not write a queued language preference into a later session', async () => {
		const h = createHarness();
		h.api.secretSessionGeneration = 3;
		h.api.isSecretSessionCurrent = (generation) => generation === h.api.secretSessionGeneration;
		const saving = h.api.setThemePublicPreferences({ language: 'en' });
		h.api.secretSessionGeneration = 4;
		expect(await saving).toMatchObject({ status: 'session-invalidated' });
		expect(h.posts()).toEqual([]);
	});
});

describe('language preference loading', () => {
	it('preserves a setup language stored only in this browser when the server has no language preference', async () => {
		const env = { SECRETS_KV: { get: async () => JSON.stringify({ maxBackups: 50 }) }, LOG_LEVEL: 'ERROR' };
		const h = createHarness({
			fetchImpl: () => handleGetSettings({ method: 'GET', headers: new Headers() }, env),
		});
		h.api.setLanguage('en');
		await h.api.loadPreferences();
		expect(h.api.getLanguage()).toBe('en');
		expect(h.elements.get('settingsLanguage').value).toBe('en');
		expect(h.storage.get('language')).toBe('en');
		expect(h.elements.get('settingsMaxBackups').value).toBe('50');
	});

	it('applies an explicitly saved auto preference even when this browser previously selected English', async () => {
		const env = { SECRETS_KV: { get: async () => JSON.stringify({ language: 'auto' }) }, LOG_LEVEL: 'ERROR' };
		const h = createHarness({
			fetchImpl: () => handleGetSettings({ method: 'GET', headers: new Headers() }, env),
		});
		h.api.setLanguage('en');
		await h.api.loadPreferences();
		expect(h.api.getLanguagePreference()).toBe('auto');
		expect(h.api.getLanguage()).toBe('zh-CN');
		expect(h.elements.get('settingsLanguage').value).toBe('auto');
	});

	it('applies the saved server language when there are no local edits', async () => {
		const h = createHarness({ settings: { language: 'zh-TW' } });
		await h.api.loadPreferences();
		expect(h.api.getLanguage()).toBe('zh-TW');
		expect(h.elements.get('settingsLanguage').value).toBe('zh-TW');
		expect(h.storage.get('language')).toBe('zh-TW');
	});

	it('keeps a newly saved language when an earlier preference load returns late', async () => {
		const load = deferred();
		const h = createHarness({
			settings: { language: 'auto' },
			fetchImpl: (_url, options, settings) => {
				if (options?.method !== 'POST') {
					return load.promise;
				}
				Object.assign(settings, JSON.parse(options.body));
				return reply({ success: true, settings: { ...settings } });
			},
		});
		const loading = h.api.loadPreferences();
		await h.api.saveLanguagePreference('en');
		load.resolve(reply({ language: 'auto' }));
		await loading;
		expect(h.settings.language).toBe('en');
		expect(h.api.getLanguage()).toBe('en');
		expect(h.elements.get('settingsLanguage').value).toBe('en');
		expect(h.storage.get('language')).toBe('en');
	});

	it('ignores a preference load started while a language save is pending', async () => {
		const load = deferred();
		const save = deferred();
		const h = createHarness({
			fetchImpl: (_url, options) => (options?.method === 'POST' ? save.promise : load.promise),
		});
		const saving = h.api.saveLanguagePreference('en');
		const loading = h.api.loadPreferences();
		save.resolve(reply({ success: true, settings: { language: 'en' } }));
		await saving;
		load.resolve(reply({ language: 'auto' }));
		await loading;
		expect(h.api.getLanguage()).toBe('en');
		expect(h.elements.get('settingsLanguage').value).toBe('en');
		expect(h.storage.get('language')).toBe('en');
	});
});
