const express = require("express");
const authenticate = require("../middleware/authenticate");
const authorize = require("../middleware/authorize");
const { networkReadRateLimit } = require("../middleware/networkRateLimit");
const controller = require("../controllers/forecastingController");

const router = express.Router();

router.use(authenticate, authorize("admin", "municipality_officer"));

router.get("/demand/catalogue", networkReadRateLimit, controller.listDemandCatalogue);
router.get("/demand/series", networkReadRateLimit, controller.getDemandSeries);
router.get("/groundwater/catalogue", networkReadRateLimit, controller.listGroundwaterCatalogue);
router.get("/groundwater/series", networkReadRateLimit, controller.getGroundwaterSeries);
router.get("/groundwater/observations", networkReadRateLimit, controller.getGroundwaterObservations);
router.get("/climate/catalogue", networkReadRateLimit, controller.listClimateCatalogue);
router.get("/climate/monthly", networkReadRateLimit, controller.getClimateMonthly);
router.get("/climate/daily", networkReadRateLimit, controller.getClimateDaily);
router.get("/evaluations", networkReadRateLimit, controller.getEvaluations);

module.exports = router;