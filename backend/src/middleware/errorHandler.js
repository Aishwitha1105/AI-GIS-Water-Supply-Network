
const AppError = require("../utils/AppError");

function notFound(req, res, next) {
    next(
        new AppError(
            "Requested endpoint was not found",
            404,
            "ROUTE_NOT_FOUND"
        )
    );
}

function errorHandler(error, req, res, next) {
    if (res.headersSent) {
        return next(error);
    }

    let statusCode = 500;
    let code = "INTERNAL_SERVER_ERROR";
    let message = "An unexpected server error occurred";
    let details = null;

    if (
        error instanceof AppError &&
        Number.isInteger(error.statusCode) &&
        error.statusCode >= 400 &&
        error.statusCode <= 599
    ) {
        statusCode = error.statusCode;
        code = error.code;

        if (statusCode < 500) {
            message = error.message;
            details = error.details;
        }

    } else if (error.type === "entity.parse.failed") {
        statusCode = 400;
        code = "INVALID_JSON";
        message = "Request contains invalid JSON";

    } else if (error.type === "entity.too.large") {
        statusCode = 413;
        code = "PAYLOAD_TOO_LARGE";
        message = "Request body exceeds the allowed size";

    } else if (error.type === "encoding.unsupported") {
        statusCode = 415;
        code = "UNSUPPORTED_ENCODING";
        message = "Request encoding is not supported";

    } else if (error.code === "23505") {
        statusCode = 409;
        code = "DUPLICATE_RECORD";
        message = "The record already exists";

    } else if (error.code === "23503") {
        statusCode = 409;
        code = "REFERENCE_CONFLICT";
        message = "The operation conflicts with related records";

    } else if (error.code === "23514") {
        statusCode = 400;
        code = "CONSTRAINT_VIOLATION";
        message = "The supplied data violates a database rule";

    } else if (error.code === "57014") {
        statusCode = 503;
        code = "DATABASE_TIMEOUT";
        message = "The database operation timed out";
    }

    if (statusCode >= 500) {
        console.error("Request failed:", {
            requestId: req.requestId,
            method: req.method,
            errorCode: error.code || "UNKNOWN_ERROR",
            errorType: error.name || "Error"
        });
    }

    const response = {
        success: false,
        error: {
            code,
            message
        },
        requestId: req.requestId
    };

    if (details !== null) {
        response.error.details = details;
    }

    return res.status(statusCode).json(response);
}

module.exports = {
    notFound,
    errorHandler
};
