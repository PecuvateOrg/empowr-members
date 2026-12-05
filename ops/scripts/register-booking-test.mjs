import { register } from "node:module";
register("./alias-loader.mjs", import.meta.url);
// Next's bundler accepts this extensionless subpath; Node's ESM resolver
// needs the file extension before mock.module() can substitute the adapter.
register("data:text/javascript," + encodeURIComponent(`
  export function resolve(specifier, context, next) {
    return next(["next/server", "next/headers"].includes(specifier) ? specifier + ".js" : specifier, context);
  }
`), import.meta.url);
