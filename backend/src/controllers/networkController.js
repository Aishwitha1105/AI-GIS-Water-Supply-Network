const networkService = require("../services/networkService");

async function listNetworks(req, res, next) {
    try {
        const result = await networkService.listNetworks(req.query);
        return res.status(200).json({
            success: true,
            data: result,
            requestId: req.requestId
        });
    } catch (error) {
        return next(error);
    }
}

async function getOverview(req, res, next) {
    try {
        const result = await networkService.getOverview(req.params.networkId, req.query);
        return res.status(200).json({
            success: true,
            data: result,
            requestId: req.requestId
        });
    } catch (error) {
        return next(error);
    }
}

async function getZones(req, res, next) {
    try {
        const result = await networkService.getZones(req.params.networkId, req.query);
        return res.status(200).json({
            success: true,
            data: result,
            requestId: req.requestId
        });
    } catch (error) {
        return next(error);
    }
}

async function getNodes(req, res, next) {
    try {
        const result = await networkService.getNodes(req.params.networkId, req.query);
        return res.status(200).json({
            success: true,
            data: result,
            requestId: req.requestId
        });
    } catch (error) {
        return next(error);
    }
}

async function getPipes(req, res, next) {
    try {
        const result = await networkService.getPipes(req.params.networkId, req.query);
        return res.status(200).json({
            success: true,
            data: result,
            requestId: req.requestId
        });
    } catch (error) {
        return next(error);
    }
}

async function getPumps(req, res, next) {
    try {
        const result = await networkService.getPumps(req.params.networkId, req.query);
        return res.status(200).json({
            success: true,
            data: result,
            requestId: req.requestId
        });
    } catch (error) {
        return next(error);
    }
}

async function getTanks(req, res, next) {
    try {
        const result = await networkService.getTanks(req.params.networkId, req.query);
        return res.status(200).json({
            success: true,
            data: result,
            requestId: req.requestId
        });
    } catch (error) {
        return next(error);
    }
}

async function getSources(req, res, next) {
    try {
        const result = await networkService.getSources(req.params.networkId, req.query);
        return res.status(200).json({
            success: true,
            data: result,
            requestId: req.requestId
        });
    } catch (error) {
        return next(error);
    }
}

async function getInterzoneConnections(req, res, next) {
    try {
        const result = await networkService.getInterzoneConnections(req.params.networkId, req.query);
        return res.status(200).json({
            success: true,
            data: result,
            requestId: req.requestId
        });
    } catch (error) {
        return next(error);
    }
}

async function getNetworkMap(req, res, next) {
    try {
        const result = await networkService.getNetworkMap(req.params.networkId, req.query);
        return res.status(200).json({
            success: true,
            data: result,
            requestId: req.requestId
        });
    } catch (error) {
        return next(error);
    }
}

module.exports = {
    listNetworks,
    getOverview,
    getZones,
    getNodes,
    getPipes,
    getPumps,
    getTanks,
    getSources,
    getInterzoneConnections,
    getNetworkMap
};
