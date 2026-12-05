const express = require("express");

const authenticate = require(
    "../middleware/authenticate"
);

const authorize = require(
    "../middleware/authorize"
);

const adminController = require(
    "../controllers/adminController"
);

const {
    adminReadRateLimit,
    adminCreateRateLimit,
    adminMutationRateLimit
} = require(
    "../middleware/adminRateLimit"
);

const router = express.Router();

// Every administrator endpoint requires
// authentication and administrator privileges.

router.use(
    authenticate,
    authorize("admin")
);

// Account listing and individual details.

router.get(
    "/users",
    adminReadRateLimit,
    adminController.listUsers
);

router.get(
    "/users/:userId",
    adminReadRateLimit,
    adminController.getUser
);

// Staff account creation.

router.post(
    "/users",
    adminCreateRateLimit,
    adminController.createStaff
);

// Controlled account role changes.

router.patch(
    "/users/:userId/role",
    adminMutationRateLimit,
    adminController.changeRole
);

// Account activation and deactivation.

router.patch(
    "/users/:userId/status",
    adminMutationRateLimit,
    adminController.changeStatus
);

module.exports = router;