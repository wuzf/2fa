import { APP_VERSION } from '../../src/utils/version.js';
import { createAppPreviewMockSdk } from '../../src/ui/scripts/appThemePreview.js';

// Runs only inside the gallery's sandboxed frame. Host actions stay simulated.
const { appearance, mode, language, labels } = JSON.parse(document.getElementById('config').textContent);
const config = { appearance, mode, language };
const banner = document.getElementById('feedback');
let timer;
function notify() {
	banner.hidden = false;
	clearTimeout(timer);
	timer = setTimeout(() => {
		banner.hidden = true;
	}, 2200);
}
const mock = createAppPreviewMockSdk({
	config,
	call: async () => {
		notify();
		return { status: 'completed' };
	},
});
const root = document.getElementById('app');
const controller = new AbortController();
document.addEventListener(
	'click',
	(event) => {
		if (event.target.closest('a')) {
			event.preventDefault();
			notify();
		}
	},
	true,
);
// Use the actual host labels and version without reading any data from the parent window.
const snapshot = (s) => ({ ...s, host: { ...s.host, about: { ...s.host.about, version: APP_VERSION } } });
const sdk = {
	...mock.sdk,
	getSnapshot: () => snapshot(mock.sdk.getSnapshot()),
	subscribe: (listener) => mock.sdk.subscribe((s) => listener(snapshot(s))),
	i18n: {
		t: (key, params = {}) => {
			const template = labels[key];
			return typeof template === 'string' ? template.replace(/\{(\w+)\}/g, (m, k) => params[k] ?? m) : mock.sdk.i18n.t(key);
		},
	},
};
function freeze(value) {
	if (value && typeof value === 'object') {
		Object.values(value).forEach(freeze);
		Object.freeze(value);
	}
	return value;
}
function ready(ok) {
	window.parent.postMessage({ theme: appearance.package.id, ok }, '*');
}
async function start() {
	await window.demo.mount({ root, sdk, appearance: freeze(appearance), signal: controller.signal });
	ready(root.childElementCount > 0);
}
start().catch(() => {
	root.textContent = language === 'zh-CN' ? '无法显示此主题，请切换到其他主题。' : 'This theme could not load. Try another one.';
	ready(false);
});
