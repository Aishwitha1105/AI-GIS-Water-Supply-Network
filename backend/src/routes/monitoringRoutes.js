
const express = require("express");

const authenticate = require(
    "../middleware/authenticate"
);

const authorize = require(
    "../middleware/authorize"
);

const {
    networkReadRateLimit
} = require(
    "../middleware/networkRateLimit"
);

const controller = require(
    "../controllers/monitoringController"
);

const router = express.Router();

router.use(
    authenticate,
    authorize(
        "admin",
        "municipality_officer",
        "field_engineer"
    )
);

router.get(
    "/runs",
    networkReadRateLimit,
    controller.listRuns
);

router.get(
    "/scenarios",
    networkReadRateLimit,
    controller.listScenarios
);

router.get(
    "/overview",
    networkReadRateLimit,
    controller.getOverview
);

router.get(
    "/sensors",
    networkReadRateLimit,
    controller.getSensors
);

router.get(
    "/observations",
    networkReadRateLimit,
    controller.getObservations
);

router.get(
    "/zones",
    networkReadRateLimit,
    controller.getZones
);

router.get(
    "/incidents",
    networkReadRateLimit,
    controller.getIncidents
);

module.exports = router;
