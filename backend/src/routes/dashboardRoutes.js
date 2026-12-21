const express=require("express");
const authenticate=require("../middleware/authenticate");
const authorize=require("../middleware/authorize");
const {createRateLimiter}=require("../middleware/authRateLimit");
const {execute}=require("../services/dashboardService");
const router=express.Router();
const read=createRateLimiter({windowMs:60000,maxRequests:60,keyBy:"user"});
router.get("/overview",authenticate,authorize("admin","municipality_officer","field_engineer","citizen"),read,async(req,res,next)=>{
    try{
        const raw={query:req.query};
        if(req.body!==undefined)raw.body=req.body;
        const data=await execute(req.user,raw);
        return res.status(200).json({success:true,data,requestId:req.requestId});
    }catch(e){return next(e);}
});
module.exports=router;