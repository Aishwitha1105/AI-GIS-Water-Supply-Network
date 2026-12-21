const express = require("express");
const authenticate = require("../middleware/authenticate");
const authorize = require("../middleware/authorize");
const { createRateLimiter } = require("../middleware/authRateLimit");
const controller = require("../controllers/staffController");

const router = express.Router();
const all = ["admin", "municipality_officer", "field_engineer", "citizen"];
const read = createRateLimiter({ windowMs: 60 * 1000, maxRequests: 120, keyBy: "user" });
const apply = createRateLimiter({ windowMs: 15 * 60 * 1000, maxRequests: 5, keyBy: "user" });
const mutate = createRateLimiter({ windowMs: 5 * 60 * 1000, maxRequests: 30, keyBy: "user" });

router.use(authenticate);
router.get("/districts", authorize(...all), read, controller.districts);
router.get("/me", authorize(...all), read, controller.me);
router.post("/applications", authorize("citizen"), apply, controller.apply);
router.get("/applications", authorize("admin"), read, controller.applications);
router.post("/applications/:id/review", authorize("admin"), mutate, controller.review);
router.get("/directory", authorize("admin"), read, controller.directory);
router.put("/directory/:id/jurisdiction", authorize("admin"), mutate, controller.assignJurisdiction);

router.get("/directory/:id/removal", authorize("admin"), read, controller.removalPreview);
router.post("/directory/:id/removal", authorize("admin"), mutate, controller.removeAccess);

module.exports = router;