const { test } = require("node:test");
const assert = require("node:assert/strict");
const { validateId, validateQuery, NODE_TYPES, PIPE_CLASSES } = require("../src/utils/networkValidation");

function rejects(fn, code) {
    assert.throws(fn, error => error.statusCode === 400 && error.code === code);
}

test("accepts network and asset identifiers", () => {
    for (const id of ["custom_network_v1", "Z1", "P-01", "N.2", "a".repeat(128)]) assert.equal(validateId(id), id);
});
for (const value of [undefined, null, 1, [], {}, "", " a", "a ", "a/b", "a\\b", "a' OR 1=1", "a\n", "a".repeat(129)]) {
    test(`rejects invalid identifier ${JSON.stringify(value)}`, () => rejects(() => validateId(value), "INVALID_NETWORK_IDENTIFIER"));
}
test("accepts empty query", () => assert.deepEqual(validateQuery({}), {}));
test("accepts null-prototype query", () => assert.deepEqual(validateQuery(Object.create(null)), {}));
test("accepts zone filter", () => assert.deepEqual(validateQuery({zone_id:"Z1"}, ["zone_id"]), {zone_id:"Z1"}));
for (const value of NODE_TYPES) test(`accepts node type ${value}`, () => assert.deepEqual(validateQuery({node_type:value}, ["node_type"]), {node_type:value}));
for (const value of PIPE_CLASSES) test(`accepts pipe class ${value}`, () => assert.deepEqual(validateQuery({pipe_class:value}, ["pipe_class"]), {pipe_class:value}));
for (const value of ["unknown", "", ["local"], {value:"local"}, null, "Local"]) test(`rejects pipe filter ${JSON.stringify(value)}`, () => rejects(() => validateQuery({pipe_class:value}, ["pipe_class"]), "INVALID_NETWORK_FILTER"));
test("rejects unexpected query", () => rejects(() => validateQuery({extra:"1"}), "UNEXPECTED_FIELDS"));
test("rejects repeated zone filter", () => rejects(() => validateQuery({zone_id:["Z1","Z2"]}, ["zone_id"]), "INVALID_NETWORK_IDENTIFIER"));
test("rejects invalid query object", () => rejects(() => validateQuery(null), "INVALID_QUERY"));
test("rejects prototype-like key", () => rejects(() => validateQuery(JSON.parse('{"__proto__":"x"}')), "UNEXPECTED_FIELDS"));
test("accepts combined filters", () => assert.deepEqual(validateQuery({zone_id:"Z1",node_type:"tank"}, ["zone_id","node_type"]), {zone_id:"Z1",node_type:"tank"}));
