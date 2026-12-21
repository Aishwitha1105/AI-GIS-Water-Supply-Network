const express = require("express");
const authenticate = require("../middleware/authenticate");
const authorize = require("../middleware/authorize");
const {createRateLimiter}=require("../middleware/authRateLimit");
const {execute}=require("../services/waterServicesService");
const router=express.Router();
const managers=["admin","municipality_officer"];
const readers=[...managers,"citizen"];
const read=createRateLimiter({windowMs:60000,maxRequests:120,keyBy:"user"});
const write=createRateLimiter({windowMs:5*60000,maxRequests:30,keyBy:"user"});
router.use(authenticate);
function handler(action,status=200) {
    return async(req,res,next)=>{
        try {
            const raw={query:req.query};
            if(req.body!==undefined)raw.body=req.body;
            if(action==="withdraw")raw.id=req.params.id;
            const data=await execute(req.user,action,raw,req.requestId);
            return res.status(status).json({success:true,data,requestId:req.requestId});
        }catch(e){return next(e);}
    };
}
router.get("/districts",authorize(...readers),read,handler("districts"));
router.get("/information",authorize(...readers),read,handler("information"));
router.get("/notices",authorize(...readers),read,handler("notices"));
router.post("/notices",authorize(...managers),write,handler("publish",201));
router.patch("/notices/:id/withdraw",authorize(...managers),write,handler("withdraw"));
module.exports=router;