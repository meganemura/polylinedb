/**
 * Arguments from a client that lists an older definition of a tool. Such a client does not know the type of an argument
 * added since, so it sends the JSON of an array, an object, a number or a boolean as text. Each tool's own validation
 * still decides afterwards: this only reads the text as the type the tool asks for, and never guesses another one.
 */
type Schema = Record<string, unknown>;
const object = (value: unknown): value is Schema => value !== null && typeof value === 'object' && !Array.isArray(value);
const typeOf = (value: unknown): string => value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;

/** The JSON types a schema takes, or null where it does not say, which then counts as taking text. */
function accepted(schema: unknown): Set<string> | null {
  if (!object(schema)) return null;
  const choices = schema.anyOf ?? schema.oneOf;
  if (Array.isArray(choices)) {
    const each = choices.map(accepted);
    return each.every(types => types !== null) ? new Set(each.flatMap(types => [...types])) : null;
  }
  if (typeof schema.type === 'string') return new Set([schema.type]);
  if (Array.isArray(schema.type)) return new Set(schema.type.map(String));
  if (Object.hasOwn(schema, 'const')) return new Set([typeOf(schema.const)]);
  if (Array.isArray(schema.enum)) return new Set(schema.enum.map(typeOf));
  return null;
}

/** An argument that may be text stays as it was sent, also when it looks like JSON. */
export function toolArguments(inputSchema: unknown, args: Record<string, unknown>): Record<string, unknown> {
  const properties = object(inputSchema) && object(inputSchema.properties) ? inputSchema.properties : {};
  return Object.fromEntries(Object.entries(args).map(([name, value]) => {
    if (typeof value !== 'string' || !Object.hasOwn(properties, name)) return [name, value];
    const types = accepted(properties[name]);
    if (types === null || types.has('string')) return [name, value];
    let read: unknown;
    try { read = JSON.parse(value); } catch { return [name, value]; }
    const type = typeOf(read);
    return [name, types.has(type) || (type === 'number' && types.has('integer')) ? read : value];
  }));
}
