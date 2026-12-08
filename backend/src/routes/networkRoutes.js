const express = require("express");
const authenticate = require("../middleware/authenticate");
const authorize = require("../middleware/authorize");
const { networkReadRateLimit } = require("../middleware/networkRateLimit");
const controller = require("../controllers/networkController");

const router = express.Router();

router.use(authenticate, authorize("admin", "municipality_officer", "field_engineer"));

router.get("/", networkReadRateLimit, controller.listNetworks);
router.get("/:networkId/overview", networkReadRateLimit, controller.getOverview);
router.get("/:networkId/zones", networkReadRateLimit, controller.getZones);
router.get("/:networkId/nodes", networkReadRateLimit, controller.getNodes);
router.get("/:networkId/pipes", networkReadRateLimit, controller.getPipes);
router.get("/:networkId/pumps", networkReadRateLimit, controller.getPumps);
router.get("/:networkId/tanks", networkReadRateLimit, controller.getTanks);
router.get("/:networkId/sources", networkReadRateLimit, controller.getSources);
router.get("/:networkId/interzone-connections", networkReadRateLimit, controller.getInterzoneConnections);
router.get("/:networkId/map", networkReadRateLimit, controller.getNetworkMap);

module.exports = router;
