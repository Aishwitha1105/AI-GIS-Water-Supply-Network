
const service = require(
    "../services/monitoringService"
);

const {
    validateMonitoringQuery
} = require(
    "../utils/monitoringValidation"
);

function handler(endpoint, operation) {
    return async function monitoringHandler(
        req,
        res,
        next
    ) {
        try {
            const query = validateMonitoringQuery(
                req.query,
                endpoint
            );

            const result = await operation(query);

            return res.status(200).json({
                success: true,
                data: result,
                requestId: req.requestId
            });
        } catch (error) {
            return next(error);
        }
    };
}

module.exports = {
    listRuns: handler(
        "runs",
        service.listRuns
    ),

    listScenarios: handler(
        "scenarios",
        service.listScenarios
    ),

    getOverview: handler(
        "overview",
        service.getOverview
    ),

    getSensors: handler(
        "sensors",
        service.getSensors
    ),

    getObservations: handler(
        "observations",
        service.getObservations
    ),

    getZones: handler(
        "zones",
        service.getZones
    ),

    getIncidents: handler(
        "incidents",
        service.getIncidents
    )
};
