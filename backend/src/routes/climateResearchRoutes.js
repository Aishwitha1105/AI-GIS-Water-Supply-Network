"use strict";
const express = require("express");
const authenticate = require("../middleware/authenticate");
const authorize = require("../middleware/authorize");
const { networkReadRateLimit } = require("../middleware/networkRateLimit");
const AppError = require("../utils/AppError");
const { execute } = require("../services/climateResearchService");
const { getDistrictStress } = require("../services/districtStressService");
const router = express.Router();

// Research information follows the existing statewide forecasting role boundary.
router.use(authenticate, authorize("admin", "municipality_officer"));
for (const endpoint of ["catalogue","enso","comparison","districts","series","feature-importance","stress"]) {
    router.get("/"+endpoint,networkReadRateLimit,async(req,res,next)=>{
        try {
            if (req.body!==undefined && (req.body===null || typeof req.body!=="object" ||
                Array.isArray(req.body) || Reflect.ownKeys(req.body).length!==0)) {
                throw new AppError("GET body is not supported",400,"INVALID_CLIMATE_RESEARCH_QUERY");
            }
            const data=endpoint==="stress" ? await getDistrictStress(req.query) : await execute(endpoint,req.query);
            res.setHeader("Cache-Control","no-store");
            return res.status(200).json({success:true,data,requestId:req.requestId});
        } catch(error) { return next(error); }
    });
}
module.exports=router;