const test = require("node:test");
const assert = require("node:assert/strict");

const AppError = require(
    "../src/utils/AppError"
);

const {
    MAX_NAME_LENGTH,
    validateFirstName,
    validateLastName,
    validateUserNames
} = require("../src/utils/nameValidation");

function expectInvalid(
    validator,
    value,
    expectedCode
) {
    assert.throws(
        () => validator(value),
        error => {
            assert.ok(error instanceof AppError);

            assert.equal(
                error.code,
                expectedCode
            );

            assert.equal(
                typeof error.message,
                "string"
            );

            assert.ok(error.message.length > 0);

            return true;
        }
    );
}

// ========================================
// 1. Configuration
// ========================================

test("maximum name length is 100", () => {
    assert.equal(MAX_NAME_LENGTH, 100);
});

// ========================================
// 2. Required first names
// ========================================

const missingFirstNames = [
    ["undefined", undefined],
    ["null", null],
    ["empty string", ""],
    ["spaces only", "   "],
    ["Unicode whitespace", "\u00A0\u2003"]
];

for (const [label, value] of missingFirstNames) {
    test(`first name rejects ${label}`, () => {
        expectInvalid(
            validateFirstName,
            value,
            "INVALID_FIRST_NAME"
        );
    });
}

// ========================================
// 3. Optional last names
// ========================================

const optionalLastNames = [
    ["undefined", undefined],
    ["null", null],
    ["empty string", ""],
    ["spaces only", "   "],
    ["Unicode whitespace", "\u00A0\u2003"]
];

for (const [label, value] of optionalLastNames) {
    test(`last name accepts ${label} as null`, () => {
        assert.equal(
            validateLastName(value),
            null
        );
    });
}

// ========================================
// 4. Invalid input types
// ========================================

const invalidTypes = [
    ["integer", 123],
    ["decimal", 12.5],
    ["boolean true", true],
    ["boolean false", false],
    ["empty array", []],
    ["nonempty array", ["Ananya"]],
    ["object", { name: "Ananya" }],
    ["boxed string", new String("Ananya")],
    ["bigint", 123n],
    ["symbol", Symbol("name")],
    ["function", () => "Ananya"],
    ["NaN", NaN]
];

for (const [label, value] of invalidTypes) {
    test(`first name rejects ${label}`, () => {
        expectInvalid(
            validateFirstName,
            value,
            "INVALID_FIRST_NAME"
        );
    });

    test(`last name rejects ${label}`, () => {
        expectInvalid(
            validateLastName,
            value,
            "INVALID_LAST_NAME"
        );
    });
}

// ========================================
// 5. Normalization and name structure
// ========================================

const normalizationCases = [
    ["ordinary name", "Ananya", "Ananya"],

    ["leading spaces", "  Ananya", "Ananya"],

    ["trailing spaces", "Ananya  ", "Ananya"],

    ["surrounding spaces", "  Ananya  ", "Ananya"],

    ["uppercase", "ANANYA", "ANANYA"],

    ["lowercase", "ananya", "ananya"],

    ["mixed case", "McDonald", "McDonald"],

    ["internal space", "Mary Jane", "Mary Jane"],

    ["multiple internal spaces",
        "Mary  Jane", "Mary  Jane"],

    ["hyphenated name", "Anne-Marie", "Anne-Marie"],

    ["ASCII apostrophe", "O'Connor", "O'Connor"],

    ["Unicode apostrophe",
        "O\u2019Connor", "O\u2019Connor"],

    ["initials", "A. R.", "A. R."],

    ["Unicode surrounding whitespace",
        "\u00A0Ananya\u2003", "Ananya"],

    ["NFC normalization",
        "E\u0301lodie", "\u00C9lodie"],

    ["already normalized Unicode",
        "\u00C9lodie", "\u00C9lodie"]
];

for (
    const [label, input, expected]
    of normalizationCases
) {
    test(`first name preserves or normalizes ${label}`, () => {
        assert.equal(
            validateFirstName(input),
            expected
        );
    });

    test(`last name preserves or normalizes ${label}`, () => {
        assert.equal(
            validateLastName(input),
            expected
        );
    });
}

// ========================================
// 6. International name support
// ========================================

const internationalNames = [
    ["Telugu", "\u0C38\u0C40\u0C24"],

    ["Hindi", "\u0938\u0940\u0924\u093E"],

    ["Tamil", "\u0B95\u0BA3\u0BCD\u0BA3\u0BA9\u0BCD"],

    ["Arabic", "\u0645\u062D\u0645\u062F"],

    ["Chinese", "\u674E"],

    ["Japanese", "\u592A\u90CE"],

    ["Korean", "\uBBFC\uC900"],

    ["Cyrillic", "\u0410\u043D\u043D\u0430"],

    ["Greek", "\u039C\u03B1\u03C1\u03AF\u03B1"],

    ["French", "\u00C9lodie"],

    ["Spanish", "Jos\u00E9"],

    ["German", "M\u00FCller"]
];

for (const [label, value] of internationalNames) {
    test(`first name supports ${label}`, () => {
        assert.equal(
            validateFirstName(value),
            value.normalize("NFC")
        );
    });

    test(`last name supports ${label}`, () => {
        assert.equal(
            validateLastName(value),
            value.normalize("NFC")
        );
    });
}

// ========================================
// 7. Length boundaries
// ========================================

for (const length of [1, 99, 100]) {
    test(`first name accepts ${length} code points`, () => {
        const value = "A".repeat(length);

        assert.equal(
            validateFirstName(value),
            value
        );
    });

    test(`last name accepts ${length} code points`, () => {
        const value = "B".repeat(length);

        assert.equal(
            validateLastName(value),
            value
        );
    });
}

for (const length of [101, 200]) {
    test(`first name rejects ${length} code points`, () => {
        expectInvalid(
            validateFirstName,
            "A".repeat(length),
            "INVALID_FIRST_NAME"
        );
    });

    test(`last name rejects ${length} code points`, () => {
        expectInvalid(
            validateLastName,
            "B".repeat(length),
            "INVALID_LAST_NAME"
        );
    });
}

test("length is checked after trimming", () => {
    const value = "A".repeat(100);

    assert.equal(
        validateFirstName(`  ${value}  `),
        value
    );
});

test("length is checked after NFC normalization", () => {
    const value = "e\u0301".repeat(100);

    assert.equal(
        validateFirstName(value),
        "\u00E9".repeat(100)
    );
});

test("supplementary Unicode letters count as one code point", () => {
    const value = "\u{10400}".repeat(100);

    assert.equal(value.length, 200);

    assert.equal(
        Array.from(value).length,
        100
    );

    assert.equal(
        validateFirstName(value),
        value
    );
});

test("101 supplementary Unicode letters are rejected", () => {
    expectInvalid(
        validateFirstName,
        "\u{10400}".repeat(101),
        "INVALID_FIRST_NAME"
    );
});

// ========================================
// 8. Control characters
// ========================================

const controlCases = [
    ["NUL", "Ana\u0000nya"],
    ["tab", "Ana\tnya"],
    ["newline", "Ana\nnya"],
    ["carriage return", "Ana\rnya"],
    ["escape", "Ana\u001Bnya"],
    ["delete", "Ana\u007Fnya"],
    ["C1 control", "Ana\u0085nya"],
    ["leading tab", "\tAnanya"],
    ["trailing newline", "Ananya\n"],
    ["control-only value", "\t\n"]
];

for (const [label, value] of controlCases) {
    test(`first name rejects ${label}`, () => {
        expectInvalid(
            validateFirstName,
            value,
            "INVALID_FIRST_NAME"
        );
    });

    test(`last name rejects ${label}`, () => {
        expectInvalid(
            validateLastName,
            value,
            "INVALID_LAST_NAME"
        );
    });
}

// ========================================
// 9. Malformed Unicode
// ========================================

const malformedUnicode = [
    ["lone high surrogate", "\uD800"],
    ["lone low surrogate", "\uDC00"],
    ["embedded high surrogate", "Ana\uD800nya"],
    ["embedded low surrogate", "Ana\uDC00nya"]
];

for (const [label, value] of malformedUnicode) {
    test(`first name rejects ${label}`, () => {
        expectInvalid(
            validateFirstName,
            value,
            "INVALID_FIRST_NAME"
        );
    });

    test(`last name rejects ${label}`, () => {
        expectInvalid(
            validateLastName,
            value,
            "INVALID_LAST_NAME"
        );
    });
}

// ========================================
// 10. Invisible formatting characters
// ========================================

const disallowedFormatting = [
    ["zero-width space", "Ana\u200Bnya"],
    ["left-to-right mark", "Ana\u200Enya"],
    ["right-to-left mark", "Ana\u200Fnya"],
    ["bidirectional override", "Ana\u202Enya"],
    ["word joiner", "Ana\u2060nya"],
    ["byte order mark", "\uFEFFAnanya"],
    ["soft hyphen", "Ana\u00ADnya"]
];

for (
    const [label, value]
    of disallowedFormatting
) {
    test(`first name rejects ${label}`, () => {
        expectInvalid(
            validateFirstName,
            value,
            "INVALID_FIRST_NAME"
        );
    });

    test(`last name rejects ${label}`, () => {
        expectInvalid(
            validateLastName,
            value,
            "INVALID_LAST_NAME"
        );
    });
}

test("zero-width non-joiner is permitted with name content", () => {
    const value = "\u0645\u06CC\u200C\u0631\u0627";

    assert.equal(
        validateFirstName(value),
        value.normalize("NFC")
    );
});

test("zero-width joiner is permitted with name content", () => {
    const value = "\u0915\u094D\u200D\u0937";

    assert.equal(
        validateFirstName(value),
        value.normalize("NFC")
    );
});

// ========================================
// 11. Meaningful name content
// ========================================

const invalidContent = [
    ["hyphens only", "---"],
    ["apostrophes only", "'''"],
    ["punctuation only", "..."],
    ["symbols only", "@#$"],
    ["emoji only", "\u{1F600}"],
    ["combining marks only", "\u0301\u0302"],
    ["joiners only", "\u200C\u200D"]
];

for (const [label, value] of invalidContent) {
    test(`first name rejects ${label}`, () => {
        expectInvalid(
            validateFirstName,
            value,
            "INVALID_FIRST_NAME"
        );
    });

    test(`last name rejects ${label}`, () => {
        expectInvalid(
            validateLastName,
            value,
            "INVALID_LAST_NAME"
        );
    });
}

test("name containing letters and numbers is permitted", () => {
    assert.equal(
        validateFirstName("Name2"),
        "Name2"
    );
});

test("numeric name content follows the current policy", () => {
    assert.equal(
        validateFirstName("123"),
        "123"
    );
});

// ========================================
// 12. Combined name validation
// ========================================

test("validates both names together", () => {
    assert.deepEqual(
        validateUserNames("Ananya", "Sharma"),
        {
            first_name: "Ananya",
            last_name: "Sharma"
        }
    );
});

test("normalizes both names together", () => {
    assert.deepEqual(
        validateUserNames(
            "  Ananya  ",
            "  Sharma  "
        ),
        {
            first_name: "Ananya",
            last_name: "Sharma"
        }
    );
});

test("combined validation accepts missing last name", () => {
    assert.deepEqual(
        validateUserNames("Ananya"),
        {
            first_name: "Ananya",
            last_name: null
        }
    );
});

test("combined validation accepts null last name", () => {
    assert.deepEqual(
        validateUserNames("Ananya", null),
        {
            first_name: "Ananya",
            last_name: null
        }
    );
});

test("combined validation accepts blank last name", () => {
    assert.deepEqual(
        validateUserNames("Ananya", "   "),
        {
            first_name: "Ananya",
            last_name: null
        }
    );
});

test("combined validation rejects invalid first name", () => {
    assert.throws(
        () => validateUserNames("", "Sharma"),
        {
            code: "INVALID_FIRST_NAME"
        }
    );
});

test("combined validation rejects invalid last name", () => {
    assert.throws(
        () => validateUserNames("Ananya", 123),
        {
            code: "INVALID_LAST_NAME"
        }
    );
});

test("combined validation checks first name first", () => {
    assert.throws(
        () => validateUserNames("", 123),
        {
            code: "INVALID_FIRST_NAME"
        }
    );
});

test("combined validation permits identical names", () => {
    assert.deepEqual(
        validateUserNames("Ananya", "Ananya"),
        {
            first_name: "Ananya",
            last_name: "Ananya"
        }
    );
});