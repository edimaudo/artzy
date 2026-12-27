export class SchemaValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SchemaValidationError';
  }
}

const SUPPORTED_TYPES = new Set(['object', 'array', 'string', 'integer', 'number', 'boolean']);
const SUPPORTED_KEYWORDS = new Set([
  'type', 'properties', 'required', 'additionalProperties', 'items', 'enum',
  'minimum', 'maximum', 'minLength', 'maxLength', 'minItems', 'maxItems',
  'pattern', 'format', 'description', 'title', 'default'
]);
const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

export function assertSchemaDefinition(schema, path = 'schema', depth = 0) {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema) || depth > 12) {
    throw new SchemaValidationError(`${path} is not a supported JSON Schema object.`);
  }
  for (const key of Object.keys(schema)) {
    if (!SUPPORTED_KEYWORDS.has(key) && !key.startsWith('x-')) {
      throw new SchemaValidationError(`${path} uses unsupported schema keyword '${key}'.`);
    }
  }
  if (!SUPPORTED_TYPES.has(schema.type)) throw new SchemaValidationError(`${path}.type is missing or unsupported.`);
  if (schema.enum !== undefined && (!Array.isArray(schema.enum) || schema.enum.length === 0)) {
    throw new SchemaValidationError(`${path}.enum must be a non-empty array.`);
  }
  if (schema.type === 'object') {
    if (!schema.properties || typeof schema.properties !== 'object' || Array.isArray(schema.properties)) {
      throw new SchemaValidationError(`${path}.properties must be an object.`);
    }
    if (schema.required !== undefined && (!Array.isArray(schema.required) || schema.required.some((key) => typeof key !== 'string' || !(key in schema.properties)))) {
      throw new SchemaValidationError(`${path}.required contains an unknown property.`);
    }
    if (schema.additionalProperties !== undefined && schema.additionalProperties !== false) {
      throw new SchemaValidationError(`${path}.additionalProperties must be false when specified.`);
    }
    for (const [key, child] of Object.entries(schema.properties)) {
      if (FORBIDDEN_KEYS.has(key)) throw new SchemaValidationError(`${path} contains an unsafe property name.`);
      assertSchemaDefinition(child, `${path}.properties.${key}`, depth + 1);
    }
  }
  if (schema.type === 'array') {
    if (!schema.items) throw new SchemaValidationError(`${path}.items is required for arrays.`);
    assertSchemaDefinition(schema.items, `${path}.items`, depth + 1);
    for (const key of ['minItems', 'maxItems']) if (schema[key] !== undefined && (!Number.isInteger(schema[key]) || schema[key] < 0)) throw new SchemaValidationError(`${path}.${key} must be a non-negative integer.`);
  }
  for (const key of ['minimum', 'maximum']) if (schema[key] !== undefined && !Number.isFinite(schema[key])) throw new SchemaValidationError(`${path}.${key} must be numeric.`);
  for (const key of ['minLength', 'maxLength']) if (schema[key] !== undefined && (!Number.isInteger(schema[key]) || schema[key] < 0)) throw new SchemaValidationError(`${path}.${key} must be a non-negative integer.`);
  if (schema.pattern !== undefined) {
    if (typeof schema.pattern !== 'string' || schema.pattern.length > 200) throw new SchemaValidationError(`${path}.pattern is invalid.`);
    try { new RegExp(schema.pattern); } catch { throw new SchemaValidationError(`${path}.pattern is invalid.`); }
  }
  if (schema.format !== undefined && !['date', 'email'].includes(schema.format)) throw new SchemaValidationError(`${path}.format is unsupported.`);
  return true;
}

export function validateSchema(value, schema, path = 'input') {
  assertSchemaDefinition(schema, `${path} schema`);
  const fail = (reason) => { throw new SchemaValidationError(`${path} ${reason}.`); };
  if (schema.type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) fail('must be an object');
    for (const key of schema.required || []) if (!Object.hasOwn(value, key)) throw new SchemaValidationError(`${path}.${key} is required.`);
    for (const key of Object.keys(value)) {
      if (FORBIDDEN_KEYS.has(key)) throw new SchemaValidationError(`${path}.${key} is not allowed.`);
      if (!Object.hasOwn(schema.properties || {}, key)) {
        if (schema.additionalProperties === false) throw new SchemaValidationError(`${path}.${key} is not allowed.`);
      } else {
        validateSchema(value[key], schema.properties[key], `${path}.${key}`);
      }
    }
  } else if (schema.type === 'array') {
    if (!Array.isArray(value)) fail('must be an array');
    if (schema.minItems !== undefined && value.length < schema.minItems) fail(`must contain at least ${schema.minItems} items`);
    if (schema.maxItems !== undefined && value.length > schema.maxItems) fail(`must contain no more than ${schema.maxItems} items`);
    value.forEach((item, index) => validateSchema(item, schema.items, `${path}[${index}]`));
  } else if (schema.type === 'string') {
    if (typeof value !== 'string') fail('must be text');
    if (schema.minLength !== undefined && value.length < schema.minLength) fail(`must contain at least ${schema.minLength} characters`);
    if (schema.maxLength !== undefined && value.length > schema.maxLength) fail(`must contain no more than ${schema.maxLength} characters`);
    if (schema.pattern && !(new RegExp(schema.pattern).test(value))) fail('does not match the required format');
    if (schema.format === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) fail('must be a valid email address');
    if (schema.format === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(value)) fail('must be a YYYY-MM-DD date');
  } else if (schema.type === 'integer') {
    if (!Number.isInteger(value)) fail('must be an integer');
  } else if (schema.type === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) fail('must be a finite number');
  } else if (schema.type === 'boolean') {
    if (typeof value !== 'boolean') fail('must be true or false');
  }
  if (['integer', 'number'].includes(schema.type)) {
    if (schema.minimum !== undefined && value < schema.minimum) fail(`must be at least ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) fail(`must be no more than ${schema.maximum}`);
  }
  if (schema.enum && !schema.enum.some((candidate) => Object.is(candidate, value))) fail(`must be one of ${schema.enum.join(', ')}`);
  return true;
}
