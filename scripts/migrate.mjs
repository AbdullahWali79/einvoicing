// Usage: DATABASE_URL=postgresql://... node scripts/migrate.mjs
import { readFileSync } from 'node:fs';
import { neon } from '@neondatabase/serverless';

const url = process.env.DATABASE_URL;
if (!url) { console.error('Set DATABASE_URL (Neon connection string) first.'); process.exit(1); }
const sql = neon(url);
const statements = readFileSync(new URL('../db/schema.sql', import.meta.url), 'utf8')
  .split(/^--;;\s*$/m).map((s) => s.replace(/^--.*$/gm, '').trim()).filter(Boolean);
for (const s of statements) {
  await sql.query(s);
  console.log('ok:', s.split('\n')[0].slice(0, 70));
}
console.log(`Done. ${statements.length} statements applied.`);
