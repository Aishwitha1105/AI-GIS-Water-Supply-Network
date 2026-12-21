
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
    "../controllers/pipelineAnalyticsController"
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
    "/assessments",
    networkReadRateLimit,
    controller.listAssessments
);

router.get(
    "/overview",
    networkReadRateLimit,
    controller.getOverview
);

router.get(
    "/risks",
    networkReadRateLimit,
    controller.getRisks
);

router.get(
    "/details",
    networkReadRateLimit,
    controller.getDetails
);

router.get(
    "/shortlist",
    networkReadRateLimit,
    controller.getShortlist
);

module.exports = router;
