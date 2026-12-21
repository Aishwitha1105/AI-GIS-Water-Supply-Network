const service = require("../services/forecastingService");
const { validateForecastingQuery } = require("../utils/forecastingValidation");

function handler(endpoint, operation) {
    return async function forecastingHandler(req, res, next) {
        try {
            const query = validateForecastingQuery(req.query, endpoint);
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
    listDemandCatalogue: handler("demandCatalogue", service.listDemandCatalogue),
    getDemandSeries: handler("demandSeries", service.getDemandSeries),
    listGroundwaterCatalogue: handler("groundwaterCatalogue", service.listGroundwaterCatalogue),
    getGroundwaterSeries: handler("groundwaterSeries", service.getGroundwaterSeries),
    getGroundwaterObservations: handler("groundwaterObservations", service.getGroundwaterObservations),
    listClimateCatalogue: handler("climateCatalogue", service.listClimateCatalogue),
    getClimateMonthly: handler("climateMonthly", service.getClimateMonthly),
    getClimateDaily: handler("climateDaily", service.getClimateDaily),
    getEvaluations: handler("evaluations", service.getEvaluations)
};