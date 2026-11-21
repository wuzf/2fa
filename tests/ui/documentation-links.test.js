import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { SUPPORTED_LANGUAGES } from '../../src/shared/languages.js';
import { APP_LINKS, DOCUMENTATION_LINKS } from '../../src/ui/scripts/versionCheck.js';

const projectRoot = fileURLToPath(new URL('../../', import.meta.url));
const repository = 'https://github.com/wuzf/2fa/blob/main/';

describe('documentation links', () => {
	it('open the wiki in Simplified Chinese and an existing README in every other language', () => {
		expect(Object.keys(DOCUMENTATION_LINKS)).toEqual([...SUPPORTED_LANGUAGES]);
		expect(DOCUMENTATION_LINKS['zh-CN']).toBe('https://github.com/wuzf/2fa/wiki');
		// The page is rendered in Simplified Chinese before its scripts pick the language.
		expect(APP_LINKS.documentation).toBe(DOCUMENTATION_LINKS['zh-CN']);
		for (const language of SUPPORTED_LANGUAGES.filter((value) => value !== 'zh-CN')) {
			const link = DOCUMENTATION_LINKS[language];
			expect(link).toBe(`${repository}docs/${language}/README.md`);
			expect(existsSync(join(projectRoot, link.slice(repository.length))), link).toBe(true);
		}
	});
});
