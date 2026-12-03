import { createBody } from '../gateway/creation.js';
import { formatError } from '../gateway/runner.js';

const args = process.argv.slice(2);
const usage = 'Usage: node tools/create-body.mjs <body-create.json> <body-state.json>';
if (args.length === 1 && args[0] === '--help') {
  console.log(usage);
} else if (args.length !== 2) {
  console.error(usage);
  process.exitCode = 1;
} else {
  try {
    const [creationPath, statePath] = args;
    const result = await createBody({ creationPath, statePath });
    console.log(JSON.stringify(result));
  } catch (error) {
    console.error(formatError(error));
    process.exitCode = 1;
  }
}
