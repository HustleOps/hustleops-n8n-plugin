import type { IDataObject, IExecuteFunctions } from 'n8n-workflow';
import { NodeOperationError, tryToParseDateTime } from 'n8n-workflow';
import type { CoreResourceDefinition, DtoOperation } from './resourceDefinitions';

const TIMESTAMP_PATTERN =
	/^(\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d)(?::([0-5]\d)(\.\d+)?)?(Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)?$/;

function workflowTimezone(context: IExecuteFunctions): string | undefined {
	try {
		const timezone = context.getTimezone?.();
		if (typeof timezone === 'string' && timezone.trim() !== '') {
			return new Intl.DateTimeFormat('en', { timeZone: timezone }).resolvedOptions().timeZone;
		}
	} catch {
		return undefined;
	}
	return undefined;
}

function normalizeTimestamp(
	context: IExecuteFunctions,
	value: unknown,
	fieldError: (message: string) => NodeOperationError,
): string {
	const match =
		typeof value === 'string' ? TIMESTAMP_PATTERN.exec(value.trim().toUpperCase()) : null;
	if (!match) {
		throw fieldError('must be an ISO date-time string such as 2026-06-28T12:00:00Z.');
	}

	const [, dateAndMinute, seconds = '00', fraction = '', rawOffset = ''] = match;
	const wallTime = `${dateAndMinute}:${seconds}`;
	const offset =
		rawOffset.length === 5 ? `${rawOffset.slice(0, 3)}:${rawOffset.slice(3)}` : rawOffset;
	const zone = offset ? 'UTC' : workflowTimezone(context);
	if (!zone) {
		throw fieldError(
			'needs Z or an explicit UTC offset because n8n did not provide a valid workflow timezone.',
		);
	}

	let dateTime: ReturnType<typeof tryToParseDateTime>;
	try {
		dateTime = tryToParseDateTime(`${wallTime}${offset}`, zone);
	} catch {
		throw fieldError('must be a valid ISO date and time.');
	}

	// A nonexistent local time can be shifted by the parser to a different wall time.
	if (dateTime.toISO({ includeOffset: false, suppressMilliseconds: true }) !== wallTime) {
		throw fieldError(
			'must identify a valid instant. Enter a valid date and time with Z or an explicit UTC offset.',
		);
	}
	if (offset) return `${wallTime}${fraction}${offset}`;

	if (
		typeof dateTime.getPossibleOffsets !== 'function' ||
		dateTime.getPossibleOffsets().length !== 1
	) {
		throw fieldError(
			'does not identify a unique instant in the workflow timezone. Use Z or an explicit UTC offset.',
		);
	}

	const utc = dateTime.toUTC().toISO({ suppressMilliseconds: true });
	if (!utc || utc.length !== 20) {
		throw fieldError('must resolve to a valid four-digit year in UTC.');
	}
	// Keep fractional precision from the input when serializing the resolved UTC second.
	return `${utc.slice(0, -1)}${fraction}Z`;
}

export function normalizeCommandTimestamps(
	context: IExecuteFunctions,
	itemIndex: number,
	definition: CoreResourceDefinition,
	operation: DtoOperation,
	command: IDataObject & { items: IDataObject[] },
): IDataObject {
	const allowedFields = operation === 'create' ? definition.createFields : definition.updateFields;
	const timestampFields = allowedFields.filter(
		(field) => definition.fieldSpecs[field]?.type === 'date-time',
	);
	if (timestampFields.length === 0) return command;

	const payloadKey = operation === 'create' ? 'data' : 'changes';
	const isAlertCreate = definition.resource === 'alert' && operation === 'create';
	return {
		...command,
		items: command.items.map((item, commandIndex) => {
			const fieldError = (field: string, message: string) =>
				new NodeOperationError(
					context.getNode(),
					`${definition.displayName} ${operation} items[${commandIndex}].${payloadKey}.${field} ${message}`,
					{ itemIndex },
				);
			const payload = item[payloadKey];
			if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
				if (isAlertCreate) {
					throw fieldError('detectedAt', 'requires an alert data object.');
				}
				return item;
			}

			const normalized = { ...(payload as IDataObject) };
			for (const field of timestampFields) {
				const value = normalized[field];
				if ((value === undefined || value === null) && !isAlertCreate) continue;
				normalized[field] = normalizeTimestamp(context, value, (message) =>
					fieldError(field, message),
				);
			}
			const result: IDataObject = { ...item, [payloadKey]: normalized };
			if (isAlertCreate && result.incident === null) delete result.incident;
			return result;
		}),
	};
}
