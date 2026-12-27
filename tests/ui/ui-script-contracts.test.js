import { createContext, runInContext } from 'node:vm';
import { parse } from 'acorn';
import { describe, expect, it } from 'vitest';
import { getCoreScripts, getModuleCode, getScripts } from '../../src/ui/scripts/index.js';
import { getStateCode } from '../../src/ui/scripts/state.js';

const LAZY_MODULES = ['import', 'export', 'backup', 'qrcode', 'tools', 'googleMigration', 'appearance', 'agent'];

const ALLOWED_EXTERNAL_TYPEOF_GLOBALS = new Set([
	// Standard browser / Web API globals
	'MessageChannel',
	'MutationObserver',
	'ResizeObserver',
	'cancelAnimationFrame',
	'clearTimeout',
	'crypto',
	'document',
	'event',
	'getComputedStyle',
	'localStorage',
	'navigator',
	'requestAnimationFrame',
	'setTimeout',
	'window',
	// Lazy-loaded CDN vendor globals
	'jsQR',
	'qrcode',
	// Legacy standalone i18n fallback hook
	'updateSearchStats',
]);

// Core host write/session helpers whose call-site arity must match their declarations.
const CRITICAL_HOST_CALL_ARITY = {
	queueSecretWrite: { min: 4, max: 4 },
	beginSecretWrite: { min: 2, max: 3 },
	isSecretSessionCurrent: { min: 1, max: 1 },
	handleUnauthorized: { min: 0, max: 1 },
	markSecretAccessVerified: { min: 0, max: 1 },
};

function collectPatternNames(pattern, target) {
	if (!pattern) {
		return;
	}
	if (pattern.type === 'Identifier') {
		target.add(pattern.name);
	} else if (pattern.type === 'AssignmentPattern') {
		collectPatternNames(pattern.left, target);
	} else if (pattern.type === 'RestElement') {
		collectPatternNames(pattern.argument, target);
	} else if (pattern.type === 'ArrayPattern') {
		for (const element of pattern.elements) {
			collectPatternNames(element, target);
		}
	} else if (pattern.type === 'ObjectPattern') {
		for (const property of pattern.properties) {
			collectPatternNames(property.type === 'RestElement' ? property.argument : property.value, target);
		}
	}
}

function collectBlockDeclarations(statements, target) {
	for (const statement of statements) {
		if (statement.type === 'FunctionDeclaration' && statement.id) {
			target.add(statement.id.name);
		} else if (statement.type === 'VariableDeclaration') {
			for (const declarator of statement.declarations) {
				collectPatternNames(declarator.id, target);
			}
		} else if (statement.type === 'ClassDeclaration' && statement.id) {
			target.add(statement.id.name);
		}
	}
}

function walkWithScope(node, scope, visitor) {
	if (!node || typeof node !== 'object') {
		return;
	}
	let nextScope = scope;
	if (node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression' || node.type === 'ArrowFunctionExpression') {
		nextScope = new Set(scope);
		if (node.id) {
			nextScope.add(node.id.name);
		}
		for (const param of node.params) {
			collectPatternNames(param, nextScope);
		}
		if (node.body && node.body.type === 'BlockStatement') {
			collectBlockDeclarations(node.body.body, nextScope);
		}
	} else if (node.type === 'BlockStatement') {
		nextScope = new Set(scope);
		collectBlockDeclarations(node.body, nextScope);
	} else if (node.type === 'CatchClause' && node.param) {
		nextScope = new Set(scope);
		collectPatternNames(node.param, nextScope);
	} else if (node.type === 'ForStatement' || node.type === 'ForOfStatement' || node.type === 'ForInStatement') {
		nextScope = new Set(scope);
		const init = node.init || node.left;
		if (init && init.type === 'VariableDeclaration') {
			for (const declarator of init.declarations) {
				collectPatternNames(declarator.id, nextScope);
			}
		}
	}

	visitor(node, nextScope);

	for (const key of Object.keys(node)) {
		if (key === 'start' || key === 'end' || key === 'type') {
			continue;
		}
		const value = node[key];
		if (Array.isArray(value)) {
			for (const item of value) {
				walkWithScope(item, nextScope, visitor);
			}
		} else if (value && typeof value.type === 'string') {
			walkWithScope(value, nextScope, visitor);
		}
	}
}

function parseScript(code) {
	return parse(code, { ecmaVersion: 2022, sourceType: 'script' });
}

describe('UI emitted script cross-module contracts', () => {
	const coreCode = getCoreScripts();
	const moduleEntries = [['core', coreCode], ...LAZY_MODULES.map((name) => [name, getModuleCode(name)])];
	const parsedModules = moduleEntries.map(([name, code]) => [name, parseScript(code)]);

	const allTopLevelDeclarations = new Set();
	for (const [, ast] of parsedModules) {
		collectBlockDeclarations(ast.body, allTopLevelDeclarations);
	}

	it('parses full combined script and every lazy module as valid ES2022 scripts', () => {
		expect(() => parseScript(getScripts())).not.toThrow();
		for (const [name, ast] of parsedModules) {
			expect(ast.type, `${name} should parse as Program`).toBe('Program');
		}
	});

	it('calls critical host write/session helpers with matching argument counts across all modules', () => {
		const violations = [];
		for (const [name, ast] of parsedModules) {
			walkWithScope(ast, new Set(), (node, scope) => {
				if (node.type !== 'CallExpression' || node.callee.type !== 'Identifier') {
					return;
				}
				const fnName = node.callee.name;
				const contract = CRITICAL_HOST_CALL_ARITY[fnName];
				if (!contract || scope.has(fnName)) {
					return;
				}
				if (node.arguments.some((arg) => arg.type === 'SpreadElement')) {
					return;
				}
				const count = node.arguments.length;
				if (count < contract.min || count > contract.max) {
					violations.push(`${name}: ${fnName}() called with ${count} arg(s), expected ${contract.min}..${contract.max}`);
				}
			});
		}
		expect(violations).toEqual([]);
	});

	it('does not guard phantom undefined host helpers via typeof across emitted scripts', () => {
		const unresolved = [];
		for (const [name, ast] of parsedModules) {
			walkWithScope(ast, new Set(), (node, scope) => {
				if (node.type !== 'UnaryExpression' || node.operator !== 'typeof' || node.argument.type !== 'Identifier') {
					return;
				}
				const identifier = node.argument.name;
				if (scope.has(identifier) || allTopLevelDeclarations.has(identifier) || ALLOWED_EXTERNAL_TYPEOF_GLOBALS.has(identifier)) {
					return;
				}
				unresolved.push(`${name}: typeof ${identifier}`);
			});
		}
		expect([...new Set(unresolved)]).toEqual([]);
	});

	it('fails fast in queueSecretWrite when called with mismatched arguments', () => {
		const context = createContext({});
		runInContext(getStateCode(), context);
		expect(() => context.queueSecretWrite(() => Promise.resolve())).toThrow(/queueSecretWrite requires/);
		expect(() => context.queueSecretWrite('add', null, undefined, () => Promise.resolve())).toThrow(/queueSecretWrite requires/);
		expect(() => context.queueSecretWrite('add', null, 0, null)).toThrow(/queueSecretWrite requires/);
	});
});
