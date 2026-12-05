
class AppError extends Error {
    constructor(
        message,
        statusCode = 500,
        code = "APPLICATION_ERROR",
        details = null
    ) {
        super(message);

        this.name = "AppError";
        this.statusCode = statusCode;
        this.code = code;
        this.details = details;

        Error.captureStackTrace(this, AppError);
    }
}

module.exports = AppError;
