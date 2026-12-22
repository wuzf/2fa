import { defineConfig } from '@playwright/test';

export default defineConfig({
	testDir: '.',
	testMatch: 'release-smoke.spec.js',
	fullyParallel: false,
	workers: 1,
	timeout: 180_000,
	outputDir: '../../test-results/release-smoke',
	use: {
		actionTimeout: 15_000,
		navigationTimeout: 20_000,
		trace: 'retain-on-failure',
		screenshot: 'only-on-failure',
	},
	expect: { timeout: 15_000 },
	reporter: [['list']],
});
