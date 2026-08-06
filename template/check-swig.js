const { execSync } = require("child_process");

const MIN_MAJOR = 4;
const MIN_MINOR = 3;

let output;
try {
    output = execSync("swig -version", { encoding: "utf8" });
} catch (e) {
    console.error("ERR: swig is required (4.3+)");
    process.exit(1);
}

const match = output.match(/SWIG Version (\d+)\.(\d+)/);
if (
    !match ||
    Number(match[1]) < MIN_MAJOR ||
    (Number(match[1]) === MIN_MAJOR && Number(match[2]) < MIN_MINOR)
) {
    const found = match ? `${match[1]}.${match[2]}` : "unknown";
    console.error(`ERR: swig 4.3+ is required (found ${found})`);
    process.exit(1);
}
