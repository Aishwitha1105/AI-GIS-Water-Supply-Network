// Preserve the existing application's default JSON limit.
// Only this authenticated photo upload is parsed later by its dedicated route.
module.exports = function complaintPhotoJsonGate(defaultJsonParser) {
    if (typeof defaultJsonParser !== "function") throw new TypeError("JSON middleware required");
    return function (req, res, next) {
        if (req.method === "POST" &&
            /^\/api\/complaint-evidence\/complaints\/[1-9]\d{0,18}\/?$/.test(req.path)) {
            return next();
        }
        return defaultJsonParser(req, res, next);
    };
};