const crypto = require("node:crypto");
const sharp = require("sharp");
const pool = require("../config/db");
const AppError = require("../utils/AppError");
const operations = require("./operationsService");
const { districtName, getDistrictBoundary } = require("../utils/complaintLocation");

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_BASE64 = 4 * Math.ceil(MAX_BYTES / 3);
const MAX_PHOTOS = 3;
const MAX_PIXELS = 16000000;
const ROLES = ["admin", "municipality_officer", "field_engineer", "citizen"];
const ACTIONS = ["boundary", "list", "get", "upload"];
let decoding = 0;
const fail = (message,status,code) => { throw new AppError(message,status,code); };
const exact = (value, fields) => value !== null && typeof value === "object" && !Array.isArray(value) &&
    [null,Object.prototype].includes(Object.getPrototypeOf(value)) &&
    Reflect.ownKeys(value).length === fields.length && fields.every(k=>Object.hasOwn(value,k));
function identifier(value) {
    if (typeof value !== "string" || !/^[1-9]\d{0,18}$/.test(value) || BigInt(value)>9223372036854775807n) {
        fail("Invalid record identifier",400,"INVALID_EVIDENCE_REQUEST");
    }
    return value;
}
function validate(action,raw) {
    if (!ACTIONS.includes(action)) throw new Error("Unknown complaint evidence action");
    const keys=action==="boundary"?["query"]:action==="get"?["complaintId","attachmentId","query"]:
        action==="upload"?["complaintId","query","body"]:["complaintId","query"];
    if (!exact(raw,keys) || !exact(raw.query,action==="boundary"?["district_name"]:[])) {
        fail("Unexpected evidence request fields",400,"INVALID_EVIDENCE_REQUEST");
    }
    if(action==="boundary")return {district:districtName(raw.query.district_name)};
    const result={complaintId:identifier(raw.complaintId)};
    if(action==="get")result.attachmentId=identifier(raw.attachmentId);
    if(action==="upload"){
        if(!exact(raw.body,["image_base64"])||typeof raw.body.image_base64!=="string"||
            !raw.body.image_base64.length||raw.body.image_base64.length>MAX_BASE64||
            raw.body.image_base64.length%4!==0||!/^[A-Za-z0-9+/]+={0,2}$/.test(raw.body.image_base64)){
            fail("Invalid photograph or size exceeds 2 MiB",400,"INVALID_PHOTO");
        }
        const bytes=Buffer.from(raw.body.image_base64,"base64");
        if(!bytes.length||bytes.length>MAX_BYTES||bytes.toString("base64")!==raw.body.image_base64)
            fail("Invalid photograph encoding",400,"INVALID_PHOTO");
        result.bytes=bytes;
    }
    return result;
}
function signature(bytes) {
    if(bytes.length>=3&&bytes[0]===255&&bytes[1]===216&&bytes[2]===255)return "jpeg";
    if(bytes.length>=8&&bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))return "png";
    if(bytes.length>=12&&bytes.toString("ascii",0,4)==="RIFF"&&bytes.toString("ascii",8,12)==="WEBP")return "webp";
    return null;
}
async function normalizePhoto(bytes) {
    const format=signature(bytes);
    if(!format)fail("Only JPEG, PNG and WebP photographs are accepted",400,"INVALID_PHOTO");
    if(decoding>=2)fail("Photograph processing is busy; retry shortly",503,"PHOTO_PROCESSING_BUSY");
    decoding++;
    try{
        const decoder=sharp(bytes,{limitInputPixels:MAX_PIXELS,failOn:"warning"});
        const meta=await decoder.metadata();
        if(meta.format!==format||!Number.isSafeInteger(meta.width)||!Number.isSafeInteger(meta.height)||
            meta.width<1||meta.height<1||meta.width*meta.height>MAX_PIXELS||(meta.pages??1)!==1){
            fail("Choose a still photo of at most 16 megapixels",400,"INVALID_PHOTO");
        }
        // Decode, honor orientation, resize, flatten transparency and re-encode.
        // No metadata-preservation option: EXIF, GPS and original file names are not stored.
        const image=await decoder.rotate().resize({width:1600,height:1600,fit:"inside",withoutEnlargement:true})
            .flatten({background:"#ffffff"}).jpeg({quality:82}).toBuffer();
        if(!image.length||image.length>MAX_BYTES) fail("Normalized photograph exceeds the size limit",400,"INVALID_PHOTO");
        return image;
    }catch(error){
        if(error instanceof AppError)throw error;
        fail("The image could not be decoded safely",400,"INVALID_PHOTO");
    }finally{decoding--;}
}
async function actorFor(client,identity,write){
    if(!identity||!ROLES.includes(identity.role_code)||!Number.isSafeInteger(identity.token_version)||
        !/^[1-9]\d{0,18}$/.test(String(identity.user_id))||BigInt(identity.user_id)>9223372036854775807n)
        fail("Authentication required",401,"AUTHENTICATION_REQUIRED");
    const {rows}=await client.query(`SELECT user_id::text,role_code,token_version FROM auth.users
        WHERE user_id=$1 AND active IS TRUE ${write?"FOR SHARE":""}`,[String(identity.user_id)]);
    const actor=rows[0];
    if(!actor||actor.role_code!==identity.role_code||actor.token_version!==identity.token_version)
        fail("Session is no longer valid",401,"TOKEN_REVOKED");
    return actor;
}
const PHOTO_FIELDS="attachment_id::text, complaint_id::text, mime_type, size_bytes::int, uploaded_at";
async function executeInTransaction(client,identity,action,raw,requestId=null){
    const input=validate(action,raw);
    const actor=await actorFor(client,identity,action==="upload");
    if(action==="boundary")return getDistrictBoundary(client,input.district);
    if(action==="upload"){
        if(actor.role_code!=="citizen")fail("Only the complaint owner can attach photos",403,"FORBIDDEN");
        const {rows}=await client.query(`SELECT status FROM citizen.complaints
            WHERE complaint_id=$1 AND user_id=$2 AND is_demonstration IS TRUE FOR UPDATE`,
            [input.complaintId,actor.user_id]);
        if(!rows.length)fail("Complaint not accessible",404,"OPERATIONS_NOT_FOUND");
        if(rows[0].status==="closed")fail("Closed complaints do not accept new photos",409,"COMPLAINT_CLOSED");
        const count=(await client.query(`SELECT count(*)::int AS count FROM citizen.complaint_attachments
            WHERE complaint_id=$1 AND image_bytes IS NOT NULL`,[input.complaintId])).rows[0].count;
        if(count>=MAX_PHOTOS)fail("A complaint can contain at most three photos",409,"PHOTO_LIMIT");
        const image=await normalizePhoto(input.bytes);
        const digest=crypto.createHash("sha256").update(image).digest("hex");
        const inserted=await client.query(`INSERT INTO citizen.complaint_attachments
            (complaint_id,uploaded_by,storage_key,mime_type,size_bytes,sha256,image_bytes)
            VALUES($1,$2,$3,'image/jpeg',$4,$5,$6)
            ON CONFLICT (complaint_id,sha256) WHERE image_bytes IS NOT NULL DO NOTHING
            RETURNING ${PHOTO_FIELDS}`,
            [input.complaintId,actor.user_id,"private-db/"+crypto.randomUUID(),image.length,digest,image]);
        if(!inserted.rows.length)fail("This photograph is already attached",409,"DUPLICATE_PHOTO");
        const attachment=inserted.rows[0];
        await client.query(`INSERT INTO operations.audit_log(actor_user_id,action,entity_type,entity_id,details)
            VALUES($1,'COMPLAINT_PHOTO_ADDED','complaint',$2,$3::jsonb)`,
            [actor.user_id,input.complaintId,JSON.stringify({attachment_id:attachment.attachment_id,request_id:requestId})]);
        return {attachment};
    }
    // Reuse the existing complaint service to enforce the same administrator,
    // district-officer, engineer-assignment and citizen-owner restrictions.
    await operations.executeInTransaction(client,identity,"getComplaint",{id:input.complaintId});
    if(action==="list"){
        const {rows}=await client.query(`SELECT ${PHOTO_FIELDS} FROM citizen.complaint_attachments
            WHERE complaint_id=$1 AND image_bytes IS NOT NULL ORDER BY attachment_id LIMIT 4`,[input.complaintId]);
        if(rows.length>MAX_PHOTOS)fail("Photograph count exceeds supported limit",500,"PHOTO_COUNT_ERROR");
        return {complaint_id:input.complaintId,attachments:rows};
    }
    const {rows}=await client.query(`SELECT ${PHOTO_FIELDS},image_bytes,sha256 FROM citizen.complaint_attachments
        WHERE complaint_id=$1 AND attachment_id=$2 AND image_bytes IS NOT NULL`,[input.complaintId,input.attachmentId]);
    if(!rows.length)fail("Photograph not found",404,"PHOTO_NOT_FOUND");
    const {image_bytes,sha256,...attachment}=rows[0];
    if(!Buffer.isBuffer(image_bytes)||image_bytes.length!==attachment.size_bytes||
        crypto.createHash("sha256").update(image_bytes).digest("hex")!==sha256)
        fail("Photograph integrity check failed",500,"PHOTO_INTEGRITY_ERROR");
    return {attachment,image_base64:image_bytes.toString("base64")};
}
async function execute(identity,action,raw,requestId=null){
    const client=await pool.connect();
    try{
        await client.query(action==="upload"?"BEGIN":"BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
        await client.query("SET LOCAL statement_timeout='15000ms'");
        await client.query("SET LOCAL lock_timeout='5000ms'");
        const result=await executeInTransaction(client,identity,action,raw,requestId);
        await client.query("COMMIT");return result;
    }catch(error){try{await client.query("ROLLBACK");}catch{}throw error;}
    finally{client.release();}
}
module.exports={execute,executeInTransaction,validate,normalizePhoto};