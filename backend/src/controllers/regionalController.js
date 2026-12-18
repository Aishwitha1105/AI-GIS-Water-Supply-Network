
const regionalService = require(
    "../services/regionalService"
);

function createHandler(method) {
    return async function regionalHandler(
        req,
        res,
        next
    ) {
        try {
            const result = await method(req.query);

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
    listDistricts: createHandler(
        regionalService.listDistricts
    ),

    getBoundaries: createHandler(
        regionalService.getBoundaries
    ),

    getOverview: createHandler(
        regionalService.getOverview
    ),

    getAvailability: createHandler(
        regionalService.getAvailability
    ),

    getStations: createHandler(
        regionalService.getStations
    )
};
