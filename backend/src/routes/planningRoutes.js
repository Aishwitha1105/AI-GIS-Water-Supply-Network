const express = require("express");
const authenticate = require("../middleware/authenticate");
const authorize = require("../middleware/authorize");
const { networkReadRateLimit } = require("../middleware/networkRateLimit");
const controller = require("../controllers/planningController");

const router = express.Router();
router.use(authenticate, authorize("admin", "municipality_officer"));
router.get("/catalogue", networkReadRateLimit, controller.listCatalogue);
router.get("/allocation", networkReadRateLimit, controller.getAllocation);
router.get("/hydraulic", networkReadRateLimit, controller.getHydraulic);
module.exports = router;

