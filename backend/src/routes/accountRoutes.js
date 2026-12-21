const express = require("express");
const authenticate = require("../middleware/authenticate");
const authorize = require("../middleware/authorize");
const { createRateLimiter } = require("../middleware/authRateLimit");
const { execute } = require("../services/accountService");

const router = express.Router();
const roles = ["admin", "municipality_officer", "field_engineer", "citizen"];
const read = createRateLimiter({ windowMs: 60000, maxRequests: 60, keyBy: "user" });
const edit = createRateLimiter({ windowMs: 5 * 60000, maxRequests: 15, keyBy: "user" });
const password = createRateLimiter({ windowMs: 15 * 60000, maxRequests: 5, keyBy: "user" });
router.use(authenticate, authorize(...roles));

function handler(action) {
    return async (req, res, next) => {
        try {
            const raw = { query: req.query };
            if (req.body !== undefined) raw.body = req.body;
            const data = await execute(req.user, action, raw, req.requestId);
            return res.status(200).json({ success: true, data, requestId: req.requestId });
        } catch (error) {
            return next(error);
        }
    };
}

router.get("/profile", read, handler("getProfile"));
router.patch("/profile", edit, handler("updateProfile"));
router.patch("/password", password, handler("changePassword"));

module.exports = router;