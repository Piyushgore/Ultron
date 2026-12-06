const Module = require("node:module");
const path = require("node:path");

const originalResolve = Module._resolveFilename;
const distRoot = path.resolve(__dirname, "..", ".test-dist");

Module._resolveFilename = function (request, parent, isMain, options) {
  if (typeof request === "string" && request.startsWith("@/")) {
    const mapped = path.join(distRoot, request.slice(2));
    return originalResolve.call(this, mapped, parent, isMain, options);
  }
  return originalResolve.call(this, request, parent, isMain, options);
};
