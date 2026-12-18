
const express = require("express");

const authenticate = require(
    "../middleware/authenticate"
);

const authorize = require(
    "../middleware/authorize"
);

const {
    networkReadRateLimit
} = require("../middleware/networkRateLimit");

const controller = require(
    "../controllers/regionalController"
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
    "/districts",
    networkReadRateLimit,
    controller.listDistricts
);

router.get(
    "/boundaries",
    networkReadRateLimit,
    controller.getBoundaries
);

router.get(
    "/overview",
    networkReadRateLimit,
    controller.getOverview
);

router.get(
    "/availability",
    networkReadRateLimit,
    controller.getAvailability
);

router.get(
    "/stations",
    networkReadRateLimit,
    controller.getStations
);

module.exports = router;
