const service = require("../services/planningService");
const { validatePlanningQuery } = require("../utils/planningValidation");

function handler(endpoint, operation) {
    return async (req, res, next) => {
        try {
            const query = validatePlanningQuery(req.query, endpoint);
            const data = await operation(query);
            return res.status(200).json({ success: true, data, requestId: req.requestId });
        } catch (error) {
            return next(error);
        }
    };
}

module.exports = {
    listCatalogue: handler("catalogue", service.listCatalogue),
    getAllocation: handler("allocation", service.getAllocation),
    getHydraulic: handler("hydraulic", service.getHydraulic)
};