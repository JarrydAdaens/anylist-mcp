// Translate the bundled v5 schema into current protobufjs reflection types.
// Only local definitions are loaded. Server responses are decoded as data.
const { Root, Type, Field, MapField, Enum } = require('protobufjs/light');

function addEnums(parent, enums = []) {
  for (const { name, values } of enums) {
    parent.add(new Enum(name, Object.fromEntries(values.map(v => [v.name, v.id]))));
  }
}

let messages;
module.exports = function buildMessages(schema) {
  if (messages) return messages;
  const root = new Root();
  const ns = root.define(schema.package);
  addEnums(ns, schema.enums);
  for (const message of schema.messages) {
    const type = new Type(message.name);
    ns.add(type);
    addEnums(type, message.enums);
    for (const { name, id, type: value, rule, keytype, options } of message.fields) {
      type.add(rule === 'map'
        ? new MapField(name, id, keytype, value, options)
        : new Field(name, id, value, rule, options));
    }
  }
  root.resolveAll();
  const result = {};
  for (const { name, fields } of schema.messages) {
    const type = ns.get(name);
    const ctor = type.ctor;
    // The pinned client builds operations with v5 setters and toBuffer().
    for (const field of fields) {
      const key = field.name;
      // Preserve absence on read so edits do not write zeroes or empty strings
      // into optional fields that were missing from the original response.
      if (field.rule === 'optional' && field.options?.default === undefined) {
        ctor.prototype[key] = null;
      }
      ctor.prototype['set' + key[0].toUpperCase() + key.slice(1)] = function (value) {
        // The legacy Recipe and RecipeCollection clients pass one operation
        // to a repeated setter. Modern protobufjs encodes only arrays.
        this[key] = field.rule === 'repeated' && value != null && !Array.isArray(value)
          ? [value] : value;
        return this;
      };
    }
    ctor.prototype.toBuffer = function () { return type.encode(this).finish(); };
    result[name] = ctor;
  }
  messages = result;
  return result;
};
