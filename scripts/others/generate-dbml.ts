import { pgGenerate } from 'drizzle-dbml-generator';
import * as schema from '../../src/database/schema';

const out = './src/database/docs/schema.dbml';

pgGenerate({ schema, out, relational: false });

console.log(`Wrote ${out}`);
