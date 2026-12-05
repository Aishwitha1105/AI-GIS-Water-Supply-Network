
const adminService = require(
    "../services/adminService"
);

async function listUsers(req, res) {
    const result = await adminService.listUsers(
        req.user,
        req.query
    );

    return res.status(200).json({
        success: true,
        data: result,
        requestId: req.requestId
    });
}

async function getUser(req, res) {
    const user = await adminService.getUser(
        req.user,
        req.params.userId
    );

    return res.status(200).json({
        success: true,
        data: {
            user
        },
        requestId: req.requestId
    });
}

async function createStaff(req, res) {
    const user = await adminService.createStaff(
        req.user,
        req.body,
        req.requestId
    );

    return res.status(201).json({
        success: true,
        message: "Staff account created successfully",
        data: {
            user
        },
        requestId: req.requestId
    });
}

async function changeRole(req, res) {
    const result = await adminService.changeRole(
        req.user,
        req.params.userId,
        req.body,
        req.requestId
    );

    return res.status(200).json({
        success: true,
        message: result.changed
            ? "Account role updated successfully"
            : "Account role is already unchanged",
        data: result,
        requestId: req.requestId
    });
}

async function changeStatus(req, res) {
    const result = await adminService.changeStatus(
        req.user,
        req.params.userId,
        req.body,
        req.requestId
    );

    return res.status(200).json({
        success: true,
        message: result.changed
            ? "Account status updated successfully"
            : "Account status is already unchanged",
        data: result,
        requestId: req.requestId
    });
}

module.exports = {
    listUsers,
    getUser,
    createStaff,
    changeRole,
    changeStatus
};
