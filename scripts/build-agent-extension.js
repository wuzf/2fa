#!/usr/bin/env node

// Local unattended Agent extension build (Chrome / Edge ONLY).
// Outputs to dist/extension-agent/{chrome,edge}, strictly isolated from store builds
// and excluded from package-extensions.js / release-assets.js.

import { build } from 'esbuild';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AGENT_EXTENSION_MANIFEST_KEY } from '../src/shared/agent-extension.js';
import { getCardProgressStyles, PROGRESS_GRADIENT, PROGRESS_HEIGHT } from '../src/ui/styles/progress.js';
import { writeNativeLocales } from '../extension/native-locales.js';
import { isMainModule } from './is-main-module.js';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(scriptDir, '..');
const sourceDir = join(rootDir, 'extension');
const outputRoot = join(rootDir, 'dist', 'extension-agent');
const targets = ['chrome', 'edge'];
const forbiddenPermissions = new Set(['cookies', 'tabs', 'declarativeNetRequest', 'webRequest', 'debugger', 'nativeMessaging']);

function readJson(path) {
	return JSON.parse(readFileSync(path, 'utf8'));
}

export function createAgentManifest(browser) {
	if (!targets.includes(browser)) {
		throw new Error(`Unsupported agent browser target: ${browser}`);
	}
	const base = readJson(join(sourceDir, 'manifest.base.json'));
	const override = readJson(join(sourceDir, `manifest.${browser}.json`));
	const manifest = {
		...base,
		...override,
		version: base.version,
		key: AGENT_EXTENSION_MANIFEST_KEY,
		host_permissions: ['https://*/*', 'http://*/*'],
	};

	for (const permission of manifest.permissions || []) {
		if (forbiddenPermissions.has(permission) || permission === '<all_urls>') {
			throw new Error(`Forbidden extension permission: ${permission}`);
		}
	}
	if (manifest.web_accessible_resources) {
		throw new Error('web_accessible_resources is not allowed');
	}
	if (manifest.externally_connectable) {
		throw new Error('externally_connectable is not allowed');
	}
	return manifest;
}

function resetOutputRoot() {
	const expectedParent = resolve(rootDir, 'dist');
	const resolvedOutput = resolve(outputRoot);
	if (relative(expectedParent, resolvedOutput) !== 'extension-agent') {
		throw new Error('Refusing to clear an unsafe agent extension output path');
	}
	rmSync(resolvedOutput, { recursive: true, force: true });
	mkdirSync(resolvedOutput, { recursive: true });
}

function buildAgentOptionsHtml(rawHtml) {
	// Inject autoconfig-scrub.js as the very first script in <head> (MV3 CSP 'self' compliant).
	return rawHtml.replace('<head>', '<head>\n\t\t<script src="autoconfig-scrub.js"></script>');
}

async function bundleAgentTarget(browser) {
	const outdir = join(outputRoot, browser);
	mkdirSync(join(outdir, 'icons'), { recursive: true });

	const common = {
		bundle: true,
		target: 'chrome127',
		platform: 'browser',
		minify: false,
		sourcemap: false,
		logLevel: 'warning',
		legalComments: 'none',
		define: { __AGENT_BUILD__: 'true' },
	};

	await Promise.all([
		build({
			...common,
			entryPoints: [join(sourceDir, 'src', 'background', 'index.js')],
			outfile: join(outdir, 'background.js'),
			format: 'esm',
		}),
		build({ ...common, entryPoints: [join(sourceDir, 'src', 'content', 'index.js')], outfile: join(outdir, 'content.js'), format: 'iife' }),
		build({
			...common,
			entryPoints: [join(sourceDir, 'src', 'content', 'source-watch.js')],
			outfile: join(outdir, 'source-watch.js'),
			format: 'iife',
		}),
		build({
			...common,
			entryPoints: [join(sourceDir, 'src', 'content', 'automatic.js')],
			outfile: join(outdir, 'automatic.js'),
			format: 'iife',
		}),
		build({ ...common, entryPoints: [join(sourceDir, 'src', 'popup', 'index.js')], outfile: join(outdir, 'popup.js'), format: 'esm' }),
		build({ ...common, entryPoints: [join(sourceDir, 'src', 'options', 'index.js')], outfile: join(outdir, 'options.js'), format: 'esm' }),
	]);

	for (const [from, to] of [
		['src/popup/popup.html', 'popup.html'],
		['src/options/autoconfig-scrub.js', 'autoconfig-scrub.js'],
		['src/options/options.css', 'options.css'],
		['src/shared/theme.css', 'theme.css'],
		['src/shared/controls.css', 'controls.css'],
		['assets/fluent-system-icons.LICENSE.txt', 'FLUENT_ICONS_LICENSE.txt'],
	]) {
		cpSync(join(sourceDir, from), join(outdir, to));
	}

	const optionsHtml = readFileSync(join(sourceDir, 'src/options/options.html'), 'utf8');
	writeFileSync(join(outdir, 'options.html'), buildAgentOptionsHtml(optionsHtml));

	const popupStyles = readFileSync(join(sourceDir, 'src/popup/popup.css'), 'utf8');
	writeFileSync(
		join(outdir, 'popup.css'),
		`${popupStyles}\n:root { --progress-height: ${PROGRESS_HEIGHT}; --progress-fill: ${PROGRESS_GRADIENT}; }\n${getCardProgressStyles()}\n`,
	);

	for (const size of [16, 32, 48, 128]) {
		const iconPath = join(sourceDir, 'assets', `icon-${size}.png`);
		if (!existsSync(iconPath)) {
			throw new Error(`Missing extension icon: ${iconPath}`);
		}
		cpSync(iconPath, join(outdir, 'icons', `icon-${size}.png`));
	}
	writeNativeLocales(outdir);
	writeFileSync(join(outdir, 'manifest.json'), `${JSON.stringify(createAgentManifest(browser), null, '\t')}\n`);
	return outdir;
}

export async function buildAgentExtensions() {
	resetOutputRoot();
	const outputs = [];
	for (const browser of targets) {
		outputs.push(await bundleAgentTarget(browser));
	}
	return outputs;
}

if (isMainModule(import.meta.url)) {
	buildAgentExtensions()
		.then((outputs) => {
			for (const output of outputs) {
				console.log(`Built agent extension: ${relative(rootDir, output)}`);
			}
		})
		.catch((error) => {
			console.error(error.message);
			process.exitCode = 1;
		});
}
