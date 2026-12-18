
const express = require("express");
const cors = require("cors");

const config = require("./config/env");
const AppError = require("./utils/AppError");

const {
    requestContext,
    securityHeaders
} = require("./middleware/security");

const {
    notFound,
    errorHandler
} = require("./middleware/errorHandler");

const authRoutes = require("./routes/authRoutes");
const adminRoutes = require("./routes/adminRoutes");
const networkRoutes = require("./routes/networkRoutes");
const regionalRoutes = require("./routes/regionalRoutes");
const app = express();

app.disable("x-powered-by");
app.set("trust proxy", false);

app.use(requestContext);
app.use(securityHeaders);

app.use(cors({
    origin(origin, callback) {
        if (
            !origin ||
            origin === config.server.frontendOrigin
        ) {
            return callback(null, true);
        }

        return callback(
            new AppError(
                "Request origin is not permitted",
                403,
                "ORIGIN_NOT_ALLOWED"
            )
        );
    },

    methods: [
        "GET",
        "POST",
        "PUT",
        "PATCH",
        "DELETE",
        "OPTIONS"
    ],

    allowedHeaders: [
        "Content-Type",
        "Authorization"
    ],

    exposedHeaders: [
        "X-Request-ID",
        "Retry-After",
        "RateLimit-Limit",
        "RateLimit-Remaining",
        "RateLimit-Reset"
    ],

    credentials: false,
    maxAge: 600
}));

app.use(express.json({
    limit: "100kb",
    strict: true
}));

// Application routes
app.use("/api/auth", authRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/network", networkRoutes);
app.use("/api/regional", regionalRoutes);
// Final error-handling middleware
app.use(notFound);
app.use(errorHandler);

module.exports = app;
