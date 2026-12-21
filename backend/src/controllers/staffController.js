const service = require("../services/staffService");
const { ID_ACTIONS } = require("../utils/staffValidation");

function handler(action, status = 200) {
    return async (req, res, next) => {
        try {
            const input = { query: req.query };
            if (ID_ACTIONS.includes(action)) input.id = req.params.id;
            if (req.body !== undefined) input.body = req.body;
            const data = await service.execute(req.user, action, input, req.requestId);
            return res.status(status).json({ success: true, data, requestId: req.requestId });
        } catch (error) {
            return next(error);
        }
    };
}

module.exports = {
    districts: handler("districts"),
    me: handler("me"),
    apply: handler("apply", 201),
    applications: handler("applications"),
    directory: handler("directory"),
    review: handler("review"),
    assignJurisdiction: handler("assignJurisdiction"),
    removalPreview: handler("removalPreview"),
    removeAccess: handler("removeAccess")
};