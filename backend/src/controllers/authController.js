
const authService = require(
    "../services/authService"
);

async function register(req, res) {
    const user = await authService.registerCitizen(
        req.body
    );

    return res.status(201).json({
        success: true,
        message: "Citizen account created successfully",
        data: {
            user
        },
        requestId: req.requestId
    });
}

async function login(req, res) {
    const result = await authService.login(
        req.body
    );

    return res.status(200).json({
        success: true,
        message: "Login successful",
        data: result,
        requestId: req.requestId
    });
}

function me(req, res) {
    return res.status(200).json({
        success: true,
        data: {
            user: authService.publicUser(req.user)
        },
        requestId: req.requestId
    });
}

module.exports = {
    register,
    login,
    me
};
