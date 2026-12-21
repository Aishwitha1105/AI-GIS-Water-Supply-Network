
const service = require(
    "../services/pipelineAnalyticsService"
);

const {
    validatePipelineAnalyticsQuery
} = require(
    "../utils/pipelineAnalyticsValidation"
);

function handler(endpoint, operation) {
    return async function pipelineAnalyticsHandler(
        req,
        res,
        next
    ) {
        try {
            const query =
                validatePipelineAnalyticsQuery(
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
    listAssessments: handler(
        "assessments",
        service.listAssessments
    ),

    getOverview: handler(
        "overview",
        service.getOverview
    ),

    getRisks: handler(
        "risks",
        service.getRisks
    ),

    getDetails: handler(
        "details",
        service.getDetails
    ),

    getShortlist: handler(
        "shortlist",
        service.getShortlist
    )
};
