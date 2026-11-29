const RSQL_OPERATORS = {
	eq: '==',
	neq: '!=',
	in: '=in=',
	notIn: '=out=',
	contains: '=contains=',
	startsWith: '=startswith=',
	gt: '=gt=',
	gte: '=ge=',
	lt: '=lt=',
	lte: '=le=',
	isNull: '=isnull=true',
	isNotNull: '=isnull=false',
} as const;

const FIELD_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/u;
const RESERVED_FIELDS = new Set(['__proto__', 'prototype', 'constructor', 'all', 'none']);
const BARE_VALUE = /^[A-Za-z0-9._:@+-]+$/u;
const PLAIN_DECIMAL = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/u;
const LONE_SURROGATE = /[\uD800-\uDFFF]/u;

export function isCollectionFilterOperator(value: unknown): value is keyof typeof RSQL_OPERATORS {
	return typeof value === 'string' && Object.prototype.hasOwnProperty.call(RSQL_OPERATORS, value);
}

export function collectionFilterQueryParams(value: unknown): { search?: string; filter?: string } {
	if (value === undefined) return {};
	const { query, expression } = filterObject(value, ['query', 'expression']);
	if (
		query !== undefined &&
		(typeof query !== 'string' || query.includes('\0') || LONE_SURROGATE.test(query))
	) {
		throw new Error('Collection search must be valid text.');
	}
	return {
		search: query?.trim() || undefined,
		filter: expression === undefined ? undefined : serializeExpression(expression),
	};
}

function serializeExpression(value: unknown): string {
	const { operator, groups } = filterObject(value, ['operator', 'groups']);
	const separator = booleanSeparator(operator);
	const entries = nonemptyArray(groups, 'groups');
	return entries
		.map((entry) => {
			const group = filterObject(entry, ['id', 'operator', 'conditions']);
			const groupSeparator = booleanSeparator(group.operator);
			const conditions = nonemptyArray(group.conditions, 'conditions');
			const serialized = conditions.map(serializeCondition).join(groupSeparator);
			// A group with a different connective must keep its own precedence.
			return entries.length > 1 && conditions.length > 1 && groupSeparator !== separator
				? `(${serialized})`
				: serialized;
		})
		.join(separator);
}

function serializeCondition(input: unknown): string {
	const { field, operator, value } = filterObject(input, ['id', 'field', 'operator', 'value']);
	if (typeof field !== 'string' || !FIELD_NAME.test(field) || RESERVED_FIELDS.has(field)) {
		throw new Error('Collection filter requires a valid field name.');
	}
	if (!isCollectionFilterOperator(operator)) {
		throw new Error('Collection filter contains an unsupported operator.');
	}
	const comparison = field + RSQL_OPERATORS[operator];
	if (operator === 'isNull' || operator === 'isNotNull') {
		if (value !== undefined) throw new Error('Collection null checks do not take a value.');
		return comparison;
	}
	if (operator === 'in' || operator === 'notIn') {
		const values = nonemptyArray(value, 'membership values').map(serializeValue);
		return `${comparison}(${values.join(',')})`;
	}
	return comparison + serializeValue(value);
}

function serializeValue(value: unknown): string {
	if (typeof value === 'boolean') return String(value);
	if (typeof value === 'number' && PLAIN_DECIMAL.test(String(value))) return String(value);
	if (typeof value !== 'string' || LONE_SURROGATE.test(value)) {
		throw new Error('Collection filter values must be text, booleans, or plain decimal numbers.');
	}
	for (const character of value) {
		const code = character.charCodeAt(0);
		if (code < 32 || code === 127) {
			throw new Error('Collection filter values cannot contain ASCII control characters.');
		}
	}
	return BARE_VALUE.test(value) ? value : `"${value.replace(/["\\]/gu, '\\$&')}"`;
}

function filterObject(value: unknown, keys: readonly string[]): Record<string, unknown> {
	if (
		!value ||
		typeof value !== 'object' ||
		Array.isArray(value) ||
		Object.keys(value).some((key) => !keys.includes(key))
	) {
		throw new Error(`Collection filter expects an object with keys from ${keys.join(', ')}.`);
	}
	return value as Record<string, unknown>;
}

function nonemptyArray(value: unknown, label: string): unknown[] {
	if (!Array.isArray(value) || value.length === 0) {
		throw new Error(`Collection filter requires a nonempty array of ${label}.`);
	}
	return value;
}

function booleanSeparator(operator: unknown): ';' | ',' {
	if (operator === 'AND') return ';';
	if (operator === 'OR') return ',';
	throw new Error('Collection filter group operator must be AND or OR.');
}
