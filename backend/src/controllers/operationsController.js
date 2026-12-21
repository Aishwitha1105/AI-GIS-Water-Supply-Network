const service = require("../services/operationsService");
const { ID_ACTIONS } = require("../utils/operationsValidation");

function handler(action, status = 200) {
    return async (req, res, next) => {
        try {
            const input = { query: req.query };
            if (ID_ACTIONS.includes(action)) input.id = req.params.id;
            if (req.body !== undefined) input.body = req.body;
            const data = await service.execute(req.user, action, input);
            return res.status(status).json({ success: true, data, requestId: req.requestId });
        } catch (error) {
            return next(error);
        }
    };
}

module.exports = {
    catalogue: handler("catalogue"),
    listComplaints: handler("listComplaints"),
    getComplaint: handler("getComplaint"),
    submitComplaint: handler("submitComplaint", 201),
    routeComplaint: handler("routeComplaint"),
    reviewComplaint: handler("reviewComplaint"),
    assignComplaint: handler("assignComplaint", 201),
    closeComplaint: handler("closeComplaint"),
    listWorkOrders: handler("listWorkOrders"),
    getWorkOrder: handler("getWorkOrder"),
    createWorkOrder: handler("createWorkOrder", 201),
    startWorkOrder: handler("startWorkOrder"),
    completeWorkOrder: handler("completeWorkOrder")
};