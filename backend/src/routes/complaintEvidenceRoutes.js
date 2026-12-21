const express=require("express");
const authenticate=require("../middleware/authenticate");
const authorize=require("../middleware/authorize");
const {createRateLimiter}=require("../middleware/authRateLimit");
const {execute}=require("../services/complaintEvidenceService");
const router=express.Router();
const read=createRateLimiter({windowMs:60000,maxRequests:60,keyBy:"user"});
const upload=createRateLimiter({windowMs:15*60000,maxRequests:12,keyBy:"user"});
const all=["admin","municipality_officer","field_engineer","citizen"];

function handler(action,status=200){
    return async(req,res,next)=>{
        try{
            const raw={query:req.query};
            if(action!=="boundary")raw.complaintId=req.params.complaintId;
            if(action==="get")raw.attachmentId=req.params.attachmentId;
            if(action==="upload")raw.body=req.body;
            else if(req.body!==undefined&&Object.keys(req.body).length!==0)
                throw new (require("../utils/AppError"))("Unexpected request body",400,"INVALID_EVIDENCE_REQUEST");
            const data=await execute(req.user,action,raw,req.requestId);
            res.set("Cache-Control","no-store");
            return res.status(status).json({success:true,data,requestId:req.requestId});
        }catch(error){return next(error);}
    };
}
router.use(authenticate);
router.get("/boundary",authorize(...all),read,handler("boundary"));
router.get("/complaints/:complaintId",authorize(...all),read,handler("list"));
router.get("/complaints/:complaintId/:attachmentId",authorize(...all),read,handler("get"));
router.post("/complaints/:complaintId",authorize("citizen"),upload,
    express.json({limit:"3mb",strict:true,inflate:false}),handler("upload",201));
module.exports=router;