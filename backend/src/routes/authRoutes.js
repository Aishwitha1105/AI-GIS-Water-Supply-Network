
const express = require("express");

const authController = require(
    "../controllers/authController"
);

const authenticate = require(
    "../middleware/authenticate"
);

const {
    loginRateLimit,
    registrationRateLimit
} = require("../middleware/authRateLimit");

const router = express.Router();

router.post(
    "/register",
    registrationRateLimit,
    authController.register
);

router.post(
    "/login",
    loginRateLimit,
    authController.login
);

router.get(
    "/me",
    authenticate,
    authController.me
);

module.exports = router;
