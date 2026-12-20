export const STORE_REVIEW_URLS = Object.freeze({
	chrome: 'https://chromewebstore.google.com/detail/lifeiloiefdlbohelpjajdbopeocalhl/reviews',
	edge: 'https://microsoftedge.microsoft.com/addons/detail/kmchncmoddhdlbpfoejeahdjhieghklm',
	firefox: 'https://addons.mozilla.org/firefox/addon/2fa-%E9%AA%8C%E8%AF%81%E5%8A%A9%E6%89%8B/reviews/',
});

const STORE_BY_RUNTIME_ID = Object.freeze({
	lifeiloiefdlbohelpjajdbopeocalhl: STORE_REVIEW_URLS.chrome,
	kmchncmoddhdlbpfoejeahdjhieghklm: STORE_REVIEW_URLS.edge,
	'2fa-verification-assistant@wuzf.github.io': STORE_REVIEW_URLS.firefox,
});

export function resolveStoreReviewUrl({ runtimeId = '', manifest = null, userAgent = '' } = {}) {
	if (typeof runtimeId === 'string' && Object.hasOwn(STORE_BY_RUNTIME_ID, runtimeId)) {
		return STORE_BY_RUNTIME_ID[runtimeId];
	}
	const ua = typeof userAgent === 'string' ? userAgent : '';
	if (manifest?.browser_specific_settings?.gecko?.id || /Firefox\//i.test(ua)) {
		return STORE_REVIEW_URLS.firefox;
	}
	if (/\bEdg(?:A|iOS|)\//i.test(ua)) {
		return STORE_REVIEW_URLS.edge;
	}
	return STORE_REVIEW_URLS.chrome;
}
