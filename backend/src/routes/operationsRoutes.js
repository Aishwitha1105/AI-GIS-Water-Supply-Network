const express = require("express");
const authenticate = require("../middleware/authenticate");
const authorize = require("../middleware/authorize");
const { createRateLimiter } = require("../middleware/authRateLimit");
const controller = require("../controllers/operationsController");

const router = express.Router();
const reviewers = ["admin", "municipality_officer"];
const staff = [...reviewers, "field_engineer"];
const all = [...staff, "citizen"];
const read = createRateLimiter({ windowMs: 60 * 1000, maxRequests: 120, keyBy: "user" });
const submit = createRateLimiter({ windowMs: 15 * 60 * 1000, maxRequests: 10, keyBy: "user" });
const mutate = createRateLimiter({ windowMs: 5 * 60 * 1000, maxRequests: 30, keyBy: "user" });

router.use(authenticate);
router.get("/catalogue", authorize(...all), read, controller.catalogue);
router.get("/complaints", authorize(...all), read, controller.listComplaints);
router.post("/complaints", authorize("citizen"), submit, controller.submitComplaint);
router.get("/complaints/:id", authorize(...all), read, controller.getComplaint);
router.post("/complaints/:id/route", authorize("admin"), mutate, controller.routeComplaint);
router.post("/complaints/:id/review", authorize(...reviewers), mutate, controller.reviewComplaint);
router.post("/complaints/:id/assign", authorize(...reviewers), mutate, controller.assignComplaint);
router.post("/complaints/:id/close", authorize(...reviewers), mutate, controller.closeComplaint);

router.get("/work-orders", authorize(...staff), read, controller.listWorkOrders);
router.post("/work-orders", authorize(...reviewers), mutate, controller.createWorkOrder);
router.get("/work-orders/:id", authorize(...staff), read, controller.getWorkOrder);
router.post("/work-orders/:id/start", authorize("field_engineer"), mutate, controller.startWorkOrder);
router.post("/work-orders/:id/complete", authorize("field_engineer"), mutate, controller.completeWorkOrder);

module.exports = router;