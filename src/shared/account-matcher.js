import { createSiteMatcher } from './site-match.js';
import { filterAccountsByQuery, getSearchFamilyNames } from './search-filter.js';

/**
 * Self-contained account matcher shared across Worker API/MCP, Web UI agent bridge, and tests.
 * Uses explicit dependency injection so browser scripts can inline it via serializeBrowserFunction().
 */
export function createAccountMatcher({ siteMatcher, searchFilter }) {
	const BASE32_PATTERN = /^[A-Z2-7]+=*$/;
	const VALID_ALGORITHMS = new Set(['SHA1', 'SHA256', 'SHA512']);
	const VALID_TYPES = new Set(['TOTP', 'HOTP', 'STEAM']);

	function normalizeId(value) {
		if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) {
			return String(value);
		}
		if (typeof value === 'string') {
			return value;
		}
		return '';
	}

	function normalizeText(value) {
		return String(value ?? '')
			.normalize('NFKC')
			.trim()
			.toLowerCase();
	}

	function normalizeAlgorithm(value) {
		if (value === undefined || value === null || value === '') {
			return 'SHA1';
		}
		if (typeof value !== 'string') {
			return null;
		}
		const normalized = value.trim().toUpperCase().replace(/-/g, '');
		return VALID_ALGORITHMS.has(normalized) ? normalized : null;
	}

	function normalizeType(value) {
		if (value === undefined || value === null || value === '') {
			return 'TOTP';
		}
		if (typeof value !== 'string') {
			return null;
		}
		const normalized = value.trim().toUpperCase();
		return VALID_TYPES.has(normalized) ? normalized : null;
	}

	function parsePositiveInt(value, fallback) {
		if (value === undefined || value === null || value === '' || value === 0 || value === '0') {
			return fallback;
		}
		const num = typeof value === 'number' ? value : typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value.trim()) : NaN;
		return Number.isSafeInteger(num) && num > 0 ? num : null;
	}

	function parseNonNegativeInt(value, fallback) {
		if (value === undefined || value === null || value === '') {
			return fallback;
		}
		const num = typeof value === 'number' ? value : typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value.trim()) : NaN;
		return Number.isSafeInteger(num) && num >= 0 ? num : null;
	}

	function isUsableSecretRecordForAgent(record) {
		if (!record || typeof record !== 'object' || Array.isArray(record)) {
			return false;
		}
		const id = normalizeId(record.id);
		if (!id) {
			return false;
		}
		const name = typeof record.name === 'string' ? record.name.trim() : '';
		if (!name) {
			return false;
		}
		if (record.account !== undefined && record.account !== null && typeof record.account !== 'string') {
			return false;
		}
		const type = normalizeType(record.type);
		if (!type) {
			return false;
		}
		const algorithm = normalizeAlgorithm(record.algorithm);
		if (!algorithm) {
			return false;
		}
		if (Object.prototype.hasOwnProperty.call(record, 'secret')) {
			if (typeof record.secret !== 'string') {
				return false;
			}
			const cleanSecret = record.secret.replace(/\s+/g, '').toUpperCase();
			if (cleanSecret.length < 8 || !BASE32_PATTERN.test(cleanSecret)) {
				return false;
			}
		}
		if (type === 'STEAM') {
			const digits = parsePositiveInt(record.digits, 5);
			const period = parsePositiveInt(record.period, 30);
			return digits === 5 && period === 30 && algorithm === 'SHA1';
		}
		const digits = parsePositiveInt(record.digits, 6);
		if (digits !== 6 && digits !== 8) {
			return false;
		}
		if (type === 'HOTP') {
			const counter = parseNonNegativeInt(record.counter, 0);
			return counter !== null;
		}
		const period = parsePositiveInt(record.period, 30);
		return period !== null;
	}

	function toPublicAccountMetadata(record, options = {}) {
		const id = normalizeId(record.id);
		const type = normalizeType(record.type) || 'TOTP';
		const algorithm = normalizeAlgorithm(record.algorithm) || 'SHA1';
		const digits = type === 'STEAM' ? 5 : parsePositiveInt(record.digits, 6) || 6;
		const metadata = {
			id,
			name: String(record.name || '').trim(),
			account: typeof record.account === 'string' ? record.account : '',
			type,
			digits,
			algorithm,
		};
		if (type === 'HOTP') {
			metadata.counter = parseNonNegativeInt(record.counter, 0) ?? 0;
			if (typeof options.allowHotpAdvance === 'boolean') {
				metadata.advanceAllowed = options.allowHotpAdvance;
			}
		} else {
			metadata.period = type === 'STEAM' ? 30 : parsePositiveInt(record.period, 30) || 30;
		}
		return metadata;
	}

	function extractDomainKeywords(hostname) {
		const host = normalizeText(hostname).replace(/^www\./, '');
		if (!host) {
			return [];
		}
		if (typeof siteMatcher.isIpLiteralHost === 'function' && siteMatcher.isIpLiteralHost(host)) {
			return [];
		}
		if (/^\d+(?:\.\d+){1,3}$/.test(host) || host.includes(':')) {
			return [];
		}
		const parts = host.split('.').filter(Boolean);
		const keywords = new Set([host]);
		if (parts.length >= 2) {
			const secondLast = parts[parts.length - 2];
			const last = parts[parts.length - 1];
			// Handle two-part TLDs like co.uk / com.cn / eu.org
			if (
				parts.length >= 3 &&
				(secondLast === 'co' || secondLast === 'com' || secondLast === 'org' || secondLast === 'net') &&
				last.length <= 3
			) {
				if (parts[parts.length - 3].length >= 2) {
					keywords.add(parts[parts.length - 3]);
				}
			} else if (secondLast.length >= 2) {
				keywords.add(secondLast);
			}
		}
		return [...keywords];
	}

	function matchesUrlOrDomain(record, familyName, urlOrDomain, options = {}) {
		const strictOtpUrl = options.strictOtpUrl === true;
		const parsed = siteMatcher.parseOriginOrDomain(urlOrDomain);
		if (!parsed) {
			return false;
		}
		// Exact HTTPS login host table & explicit private IPv4 bindings always take priority.
		if (siteMatcher.matchesSiteAccountName(record.name, parsed.origin)) {
			return true;
		}
		if (siteMatcher.isPrivateIPv4Host(parsed.hostname)) {
			return false;
		}
		if (typeof siteMatcher.isIpLiteralHost === 'function' && siteMatcher.isIpLiteralHost(parsed.hostname)) {
			return false;
		}
		// In strict OTP issuance mode, refuse plaintext http:// URLs and non-standard ports on public hosts.
		if (strictOtpUrl) {
			if (parsed.hadExplicitScheme && parsed.protocol === 'http:') {
				return false;
			}
			if (parsed.port) {
				return false;
			}
		}
		const serviceNorm = normalizeText(record.name);
		const familyNorm = normalizeText(familyName);
		// For services registered in SITES, strict OTP issuance ONLY trusts exact login hosts
		// (already checked via matchesSiteAccountName above) — never fall back to lookalike TLDs or tenant subdomains.
		if (
			strictOtpUrl &&
			typeof siteMatcher.isKnownSiteServiceName === 'function' &&
			(siteMatcher.isKnownSiteServiceName(record.name) || (familyName && siteMatcher.isKnownSiteServiceName(familyName)))
		) {
			return false;
		}
		if (!strictOtpUrl) {
			const knownNames = siteMatcher.getKnownNamesForHost(parsed.hostname);
			if (knownNames && knownNames.some((known) => serviceNorm === known || familyNorm === known)) {
				return true;
			}
		}
		const keywords = extractDomainKeywords(parsed.hostname);
		if (strictOtpUrl) {
			// Require exact label equality (length >= 3) for custom/self-hosted services; forbid short substring collisions.
			return keywords.some((kw) => kw.length >= 3 && (serviceNorm === kw || (familyNorm && familyNorm === kw)));
		}
		return keywords.some((kw) => serviceNorm === kw || (kw.length >= 3 && serviceNorm.includes(kw)) || (familyNorm && familyNorm === kw));
	}

	function compareAccountsDeterministically(a, b) {
		const nameCmp = normalizeText(a.name).localeCompare(normalizeText(b.name));
		if (nameCmp !== 0) {
			return nameCmp;
		}
		const accCmp = normalizeText(a.account).localeCompare(normalizeText(b.account));
		if (accCmp !== 0) {
			return accCmp;
		}
		return normalizeId(a.id).localeCompare(normalizeId(b.id));
	}

	function matchAccounts(records, filter = {}, options = {}) {
		const list = Array.isArray(records) ? records : [];
		const familyNames = searchFilter.getSearchFamilyNames(list);

		// Explicit ordered IDs lookup preserves caller order.
		if (Array.isArray(filter.ids)) {
			const byId = new Map();
			for (const item of list) {
				byId.set(normalizeId(item.id), item);
			}
			return filter.ids.map((rawId) => {
				const id = normalizeId(rawId);
				return { id, record: byId.get(id) || null };
			});
		}

		let candidates = list.slice();

		if (filter.id !== undefined && filter.id !== null && String(filter.id) !== '') {
			const targetId = normalizeId(filter.id);
			candidates = candidates.filter((item) => normalizeId(item.id) === targetId);
		}

		if (filter.type !== undefined && filter.type !== null && String(filter.type).trim() !== '') {
			const targetType = String(filter.type).trim().toUpperCase();
			candidates = candidates.filter((item) => (normalizeType(item.type) || 'TOTP') === targetType);
		}

		const urlTarget =
			typeof filter.url === 'string' && filter.url.trim()
				? filter.url.trim()
				: typeof filter.domain === 'string' && filter.domain.trim()
					? filter.domain.trim()
					: '';
		if (urlTarget) {
			// If both url and domain are given, intersect both.
			if (typeof filter.url === 'string' && filter.url.trim() && typeof filter.domain === 'string' && filter.domain.trim()) {
				candidates = candidates.filter(
					(item) =>
						matchesUrlOrDomain(item, familyNames.get(item) || '', filter.url.trim(), options) &&
						matchesUrlOrDomain(item, familyNames.get(item) || '', filter.domain.trim(), options),
				);
			} else {
				candidates = candidates.filter((item) => matchesUrlOrDomain(item, familyNames.get(item) || '', urlTarget, options));
			}
		}

		if (typeof filter.service === 'string' && filter.service.trim() !== '') {
			const targetService = normalizeText(filter.service);
			const exactMatches = candidates.filter((item) => normalizeText(item.name) === targetService);
			if (exactMatches.length > 0) {
				candidates = exactMatches;
			} else {
				candidates = candidates.filter((item) => {
					const nameNorm = normalizeText(item.name);
					const famNorm = normalizeText(familyNames.get(item) || '');
					return nameNorm.includes(targetService) || famNorm === targetService || famNorm.includes(targetService);
				});
			}
		}

		if (typeof filter.account === 'string' && filter.account.trim() !== '') {
			const targetAccount = normalizeText(filter.account);
			const exactMatches = candidates.filter((item) => normalizeText(item.account) === targetAccount);
			if (exactMatches.length > 0) {
				candidates = exactMatches;
			} else {
				candidates = candidates.filter((item) => normalizeText(item.account).includes(targetAccount));
			}
		}

		const queryValue =
			typeof filter.query === 'string' && filter.query.trim()
				? filter.query.trim()
				: typeof filter.q === 'string' && filter.q.trim()
					? filter.q.trim()
					: '';
		if (queryValue) {
			candidates = searchFilter.filterAccountsByQuery(candidates, queryValue, familyNames);
		}

		candidates.sort(compareAccountsDeterministically);
		return candidates;
	}

	return {
		normalizeId,
		isUsableSecretRecordForAgent,
		toPublicAccountMetadata,
		matchAccounts,
	};
}

export const { normalizeId, isUsableSecretRecordForAgent, toPublicAccountMetadata, matchAccounts } = /* @__PURE__ */ createAccountMatcher({
	siteMatcher: createSiteMatcher(),
	searchFilter: { filterAccountsByQuery, getSearchFamilyNames },
});
