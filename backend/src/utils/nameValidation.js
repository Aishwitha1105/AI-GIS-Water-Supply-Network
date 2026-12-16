const AppError = require("./AppError");

const MAX_NAME_LENGTH = 100;

// Unicode control characters, including
// ASCII and C1 control characters.
const CONTROL_CHARACTERS = /\p{Cc}/u;

// Reject invisible formatting characters
// except joiners used in some writing systems.
const FORMAT_CHARACTERS = /\p{Cf}/u;

const ALLOWED_JOINERS = new Set([
    "\u200C",
    "\u200D"
]);

// Require at least one visible name character.
// Letters and numbers are supported across
// international writing systems.
const NAME_CONTENT = /[\p{L}\p{N}]/u;

function containsDisallowedFormatCharacter(value) {
    for (const character of value) {
        if (
            FORMAT_CHARACTERS.test(character) &&
            !ALLOWED_JOINERS.has(character)
        ) {
            return true;
        }
    }

    return false;
}

function validateName(
    value,
    {
        required,
        label,
        errorCode
    }
) {
    function invalid(message) {
        throw new AppError(
            message,
            400,
            errorCode
        );
    }

    // Missing optional values become null.

    if (value === undefined || value === null) {
        if (required) {
            invalid(`${label} is required`);
        }

        return null;
    }

    // Do not convert numbers, arrays,
    // objects or other values into strings.

    if (typeof value !== "string") {
        invalid(`${label} must be a string`);
    }

    // Reject malformed UTF-16 sequences
    // before Unicode normalization.

    if (!value.isWellFormed()) {
        invalid(
            `${label} contains invalid Unicode characters`
        );
    }

    // Validate the original input before trimming
    // so that tabs and newlines are not silently removed.

    if (CONTROL_CHARACTERS.test(value)) {
        invalid(
            `${label} must not contain control characters`
        );
    }

    if (containsDisallowedFormatCharacter(value)) {
        invalid(
            `${label} contains unsupported formatting characters`
        );
    }

    // Normalize equivalent Unicode sequences
    // and remove surrounding whitespace.

    const normalized = value
        .normalize("NFC")
        .trim();

    if (normalized.length === 0) {
        if (required) {
            invalid(`${label} is required`);
        }

        return null;
    }

    // Count Unicode code points rather than
    // JavaScript UTF-16 code units.

    const characterCount = Array.from(
        normalized
    ).length;

    if (characterCount > MAX_NAME_LENGTH) {
        invalid(
            `${label} must not exceed ${MAX_NAME_LENGTH} characters`
        );
    }

    // Reject punctuation-only, symbol-only
    // and invisible-only values.

    if (!NAME_CONTENT.test(normalized)) {
        invalid(
            `${label} must contain at least one letter or number`
        );
    }

    return normalized;
}

function validateFirstName(value) {
    return validateName(value, {
        required: true,
        label: "First name",
        errorCode: "INVALID_FIRST_NAME"
    });
}

function validateLastName(value) {
    return validateName(value, {
        required: false,
        label: "Last name",
        errorCode: "INVALID_LAST_NAME"
    });
}

function validateUserNames(
    firstName,
    lastName
) {
    return {
        first_name: validateFirstName(firstName),
        last_name: validateLastName(lastName)
    };
}

module.exports = {
    MAX_NAME_LENGTH,
    validateFirstName,
    validateLastName,
    validateUserNames
};