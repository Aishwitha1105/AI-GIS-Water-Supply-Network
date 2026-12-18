
const test = require("node:test");
const assert = require("node:assert/strict");

const {
    validateDistrictName,
    validateQuery
} = require("../src/utils/regionalValidation");

const validDistricts = [
    "Hyderabad",
    "Adilabad",
    "Bhadradri Kothagudem",
    "Hanumakonda",
    "Jayashankar Bhupalapally",
    "Kumuram Bheem Asifabad",
    "Medchal Malkajgiri",
    "Yadadri Bhuvanagiri"
];

for (const district of validDistricts) {
    test(`Accepts district name: ${district}`, () => {
        assert.equal(
            validateDistrictName(district),
            district
        );
    });
}

const invalidDistricts = [
    undefined,
    null,
    "",
    " ",
    " Hyderabad",
    "Hyderabad ",
    "New  District",
    "District123",
    "../Hyderabad",
    "Hyderabad/Warangal",
    "Hyderabad\\Warangal",
    "Hyderabad;DROP TABLE",
    "Hyderabad' OR '1'='1",
    "Hyderabad\n",
    "Hyderabad\t",
    "<script>",
    ["Hyderabad"],
    ["Hyderabad", "Warangal"],
    { name: "Hyderabad" },
    123,
    true,
    "A".repeat(101)
];

function assertInvalid(work) {
    assert.throws(work, error => {
        assert.equal(
            error.code,
            "INVALID_REGIONAL_QUERY"
        );

        return true;
    });
}

invalidDistricts.forEach((value, index) => {
    test(`Rejects invalid district input ${index + 1}`, () => {
        assertInvalid(() => {
            validateDistrictName(value);
        });
    });
});

test("Accepts an empty query", () => {
    assert.deepEqual(validateQuery({}), {});
});

test("Accepts an omitted query", () => {
    assert.deepEqual(validateQuery(), {});
});

test("Accepts an optional district filter", () => {
    assert.deepEqual(
        validateQuery(
            { district_name: "Hyderabad" },
            { allowDistrict: true }
        ),
        { district_name: "Hyderabad" }
    );
});

test("Accepts an omitted optional district", () => {
    assert.deepEqual(
        validateQuery(
            {},
            { allowDistrict: true }
        ),
        {}
    );
});

test("Accepts a required district", () => {
    assert.deepEqual(
        validateQuery(
            { district_name: "Nirmal" },
            {
                allowDistrict: true,
                requireDistrict: true
            }
        ),
        { district_name: "Nirmal" }
    );
});

test("Rejects a missing required district", () => {
    assertInvalid(() => {
        validateQuery({}, {
            allowDistrict: true,
            requireDistrict: true
        });
    });
});

test("Rejects district filters on unfiltered endpoints", () => {
    assertInvalid(() => {
        validateQuery({
            district_name: "Hyderabad"
        });
    });
});

test("Rejects unknown query parameters", () => {
    assertInvalid(() => {
        validateQuery({
            unexpected: "value"
        });
    });
});

test("Rejects additional query parameters", () => {
    assertInvalid(() => {
        validateQuery(
            {
                district_name: "Hyderabad",
                extra: "value"
            },
            { allowDistrict: true }
        );
    });
});

test("Rejects duplicate district parameters", () => {
    assertInvalid(() => {
        validateQuery(
            {
                district_name: [
                    "Hyderabad",
                    "Warangal"
                ]
            },
            { allowDistrict: true }
        );
    });
});

test("Rejects nested district parameters", () => {
    assertInvalid(() => {
        validateQuery(
            {
                district_name: {
                    value: "Hyderabad"
                }
            },
            { allowDistrict: true }
        );
    });
});

test("Rejects null query", () => {
    assertInvalid(() => validateQuery(null));
});

test("Rejects array query", () => {
    assertInvalid(() => validateQuery([]));
});

test("Rejects string query", () => {
    assertInvalid(() => validateQuery("Hyderabad"));
});

test("Rejects numeric query", () => {
    assertInvalid(() => validateQuery(123));
});

test("Supports null-prototype Express query objects", () => {
    const query = Object.create(null);

    query.district_name = "Hyderabad";

    assert.deepEqual(
        validateQuery(query, {
            allowDistrict: true
        }),
        { district_name: "Hyderabad" }
    );
});

test("Rejects an unexpected prototype-related key", () => {
    const query = Object.create(null);

    query.__proto__ = "unexpected";

    assertInvalid(() => validateQuery(query));
});

test("Does not mutate the original query", () => {
    const query = Object.freeze({
        district_name: "Hyderabad"
    });

    const result = validateQuery(query, {
        allowDistrict: true
    });

    assert.notEqual(result, query);
    assert.deepEqual(result, query);
});
