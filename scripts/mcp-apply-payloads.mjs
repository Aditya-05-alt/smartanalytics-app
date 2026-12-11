import fs from 'node:fs';
import path from 'node:path';

const dir = path.resolve('.mcp-migrations');
const names = process.argv.slice(2);
if (!names.length) {
  console.error('Usage: node scripts/mcp-apply-payloads.mjs <migration_name> ...');
  process.exit(1);
}
for (const name of names) {
  const p = JSON.parse(
    fs.readFileSync(path.join(dir, `${name}.payload.json`), 'utf8')
  );
  process.stdout.write(`@@MCP_MIGRATION_START@@${name}@@\n`);
  process.stdout.write(p.query);
  process.stdout.write(`\n@@MCP_MIGRATION_END@@${name}@@\n`);
}