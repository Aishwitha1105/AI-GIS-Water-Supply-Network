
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
const monitoringRoutes = require("./routes/monitoringRoutes");
const pipelineAnalyticsRoutes = require("./routes/pipelineAnalyticsRoutes");
const forecastingRoutes = require("./routes/forecastingRoutes");
const climateResearchRoutes = require("./routes/climateResearchRoutes");
const planningRoutes = require("./routes/planningRoutes");
const operationsRoutes = require("./routes/operationsRoutes");
const staffRoutes = require("./routes/staffRoutes");
const notificationRoutes = require("./routes/notificationRoutes");
const waterServicesRoutes = require("./routes/waterServicesRoutes");
const dashboardRoutes = require("./routes/dashboardRoutes");
const accountRoutes = require("./routes/accountRoutes");
const complaintEvidenceRoutes = require("./routes/complaintEvidenceRoutes");
const reportsRoutes = require("./routes/reportsRoutes");

const complaintPhotoJsonGate = require("./middleware/complaintPhotoJsonGate");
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

app.use(
    complaintPhotoJsonGate(
        express.json({ limit: "100kb" })
    )
);
// Application routes
app.use("/api/auth", authRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/network", networkRoutes);
app.use("/api/regional", regionalRoutes);
app.use("/api/monitoring", monitoringRoutes);
app.use("/api/analytics/pipelines", pipelineAnalyticsRoutes);
app.use("/api/forecasting", forecastingRoutes);
app.use("/api/climate-research", climateResearchRoutes);
app.use("/api/planning", planningRoutes);
app.use("/api/operations", operationsRoutes);
app.use("/api/staff", staffRoutes);
app.use("/api/notifications", notificationRoutes);
app.use("/api/water-services", waterServicesRoutes);
app.use("/api/dashboard", dashboardRoutes);
app.use("/api/account", accountRoutes);
app.use("/api/complaint-evidence", complaintEvidenceRoutes);
app.use("/api/reports", reportsRoutes);
// Final error-handling middleware
app.use(notFound);
app.use(errorHandler);

module.exports = app;
