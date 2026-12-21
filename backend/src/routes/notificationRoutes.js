const express=require("express");
const authenticate=require("../middleware/authenticate");
const authorize=require("../middleware/authorize");
const { createRateLimiter }=require("../middleware/authRateLimit");
const { execute }=require("../services/notificationService");
const router=express.Router();
const read=createRateLimiter({windowMs:60000,maxRequests:120,keyBy:"user"});
const write=createRateLimiter({windowMs:60000,maxRequests:60,keyBy:"user"});
router.use(authenticate,authorize("admin","municipality_officer","field_engineer","citizen"));
function handler(action) {
    return async (req,res,next)=>{
        try {
            const raw={query:req.query};
            if (req.body!==undefined) raw.body=req.body;
            if (action==="markRead") raw.id=req.params.id;
            const data=await execute(req.user,action,raw);
            return res.status(200).json({success:true,data,requestId:req.requestId});
        } catch(e) { return next(e); }
    };
}
router.get("/",read,handler("list"));
router.patch("/read-all",write,handler("markAllRead"));
router.patch("/:id/read",write,handler("markRead"));
module.exports=router;