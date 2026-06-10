// regenerate the list of named exports in index.js from the native addon of
// the current platform, which must be installed (e.g. with
// `./platform_packages.sh install`)
//
// Node.js only exposes to ES modules the CommonJS exports it detects by
// reading the source, so each export of the addon has to be listed explicitly
const fs = require("fs");
const os = require("os");
const path = require("path");

const BEGIN = "// BEGIN GENERATED EXPORTS\n";
const END = "// END GENERATED EXPORTS\n";

const binding = require(`@rgb-tools/rgb-lib-${os.platform()}-${os.arch()}`);
const names = Object.keys(binding).sort();

// next to this script, as require resolves from here too
const indexPath = path.join(__dirname, "index.js");
const index = fs.readFileSync(indexPath, "utf8");
const begin = index.indexOf(BEGIN);
const end = index.indexOf(END);
if (begin === -1 || end === -1 || end < begin) {
    console.error("generated exports markers not found in index.js");
    process.exit(1);
}

const exportsList = names
    .map((name) => `module.exports.${name} = binding.${name};\n`)
    .join("");
fs.writeFileSync(
    indexPath,
    index.slice(0, begin + BEGIN.length) + exportsList + index.slice(end),
);
console.log(`Listed ${names.length} exports in index.js`);
