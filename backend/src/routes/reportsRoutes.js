const express=require("express");
const authenticate=require("../middleware/authenticate");
const authorize=require("../middleware/authorize");
const {createRateLimiter}=require("../middleware/authRateLimit");
const {execute}=require("../services/reportsService");
const router=express.Router();
const read=createRateLimiter({windowMs:60000,maxRequests:30,keyBy:"user"});
router.use(authenticate,authorize("admin","municipality_officer"),read);
for(const action of ["catalogue","summary"]){
    router.get("/"+action,async(req,res,next)=>{
        try{
            const raw={query:req.query};
            if(req.body!==undefined)raw.body=req.body;
            const data=await execute(req.user,action,raw);
            res.setHeader("Cache-Control","no-store");
            return res.status(200).json({success:true,data,requestId:req.requestId});
        }catch(e){return next(e);}
    });
}
module.exports=router;