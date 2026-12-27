import { describe, expect, it } from 'vitest';
import { createSiteMatcher } from '../../src/shared/site-match.js';
import { createAccountMatcher, matchAccounts, normalizeId, toPublicAccountMetadata } from '../../src/shared/account-matcher.js';
import { filterAccountsByQuery, getSearchFamilyNames } from '../../src/shared/search-filter.js';

const ACCOUNTS = [
	{ id: 0, name: 'GitHub', account: 'alice@example.com', secret: 'JBSWY3DPEHPK3PXP', type: 'TOTP', digits: 6, period: 30, algorithm: 'SHA1' },
	{ id: 'dlc-1', name: 'DLC', account: '203054', secret: 'JBSWY3DPEHPK3PXP', type: 'TOTP', digits: 6, period: 30, algorithm: 'SHA1' },
	{ id: 'other-1', name: 'OA', account: '203054', secret: 'MFRGGZDFMZTWQ2LK', type: 'TOTP', digits: 6, period: 30, algorithm: 'SHA1' },
	{ id: 'steam-1', name: 'Steam', account: 'gamer', secret: 'KRSXG5CTMVRXEZLU', type: 'STEAM', digits: 5, period: 30, algorithm: 'SHA1' },
	{ id: 'hotp-1', name: 'CorpVPN', account: 'ops', secret: 'GEZDGNBVGY3TQOJQ', type: 'HOTP', digits: 6, counter: 4, algorithm: 'SHA1' },
];

describe('shared account matcher', () => {
	it('preserves numeric ID 0 and never drops falsy IDs', () => {
		expect(normalizeId(0)).toBe('0');
		const matches = matchAccounts(ACCOUNTS, { id: '0' });
		expect(matches).toHaveLength(1);
		expect(String(matches[0].id)).toBe('0');
	});

	it('disambiguates shared account numbers across services (DLC + 203054)', () => {
		const ambiguous = matchAccounts(ACCOUNTS, { account: '203054' });
		expect(ambiguous.map((item) => item.id)).toEqual(['dlc-1', 'other-1']);

		const exact = matchAccounts(ACCOUNTS, { service: 'DLC', account: '203054' });
		expect(exact.map((item) => item.id)).toEqual(['dlc-1']);
	});

	it('supports domain and url matching via shared site-match engine', () => {
		const byDomain = matchAccounts(ACCOUNTS, { domain: 'github.com' });
		expect(byDomain.map((item) => String(item.id))).toEqual(['0']);

		const byUrl = matchAccounts(ACCOUNTS, { url: 'https://github.com/sessions/two-factor' });
		expect(byUrl.map((item) => String(item.id))).toEqual(['0']);
	});

	it('supports self-contained factory creation with custom searchFilter', () => {
		const matcher = createAccountMatcher({
			siteMatcher: createSiteMatcher(),
			searchFilter: { filterAccountsByQuery, getSearchFamilyNames },
		});
		const matches = matcher.matchAccounts(ACCOUNTS, { q: 'dlc' });
		expect(matches.map((item) => item.id)).toEqual(['dlc-1']);
	});

	it('projects public metadata without ever leaking raw secret', () => {
		const meta = toPublicAccountMetadata(ACCOUNTS[0], { allowHotpAdvance: false });
		expect(meta).toEqual({
			id: '0',
			name: 'GitHub',
			account: 'alice@example.com',
			type: 'TOTP',
			digits: 6,
			period: 30,
			algorithm: 'SHA1',
		});
		expect(meta).not.toHaveProperty('secret');

		const hotpMeta = toPublicAccountMetadata(ACCOUNTS[4], { allowHotpAdvance: true });
		expect(hotpMeta).toMatchObject({ id: 'hotp-1', type: 'HOTP', counter: 4, advanceAllowed: true });
		expect(hotpMeta).not.toHaveProperty('secret');
	});
});
