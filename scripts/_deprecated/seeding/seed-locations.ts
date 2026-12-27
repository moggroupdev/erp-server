import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { sql } from 'drizzle-orm';
import { parse } from 'csv-parse/sync';
import * as schema from '../../../src/database/schema';
import * as dotenv from 'dotenv';
import * as fs from 'fs';
import * as path from 'path';

dotenv.config();

type CountryCsvRow = {
  id: string;
  code: string;
  name_en: string;
  name_ar: string;
};

async function main() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not defined in .env');

  const pool = new Pool({ connectionString: process.env.DATABASE_URL });

  const db = drizzle(pool, { schema });

  try {
    console.log('Seeding Countries...');

    const countriesCsvPath = path.join(__dirname, '../../../data/locations/countries.csv');
    const countriesData = fs.readFileSync(countriesCsvPath, 'utf-8');
    const countriesRows = parse<CountryCsvRow>(countriesData, { columns: true, skip_empty_lines: true });

    const countriesToInsert: (typeof schema.countries.$inferInsert)[] = countriesRows.map((country) => ({
      id: country.id,
      code: country.code,
      nameEn: country.name_en,
      nameAr: country.name_ar,
    }));

    const governoratesCsvPath = path.join(__dirname, '../../../data/locations/governorates.csv');
    const governoratesData = fs.readFileSync(governoratesCsvPath, 'utf-8');
    const governoratesLines = governoratesData.trim().split('\n');

    // Skip header
    const governoratesToInsert: (typeof schema.governorates.$inferInsert)[] = [];
    for (let i = 1; i < governoratesLines.length; i++) {
      const line = governoratesLines[i].trim();
      if (!line) continue;
      // id,name_en,name_ar
      const [id, nameEn, nameAr] = line.split(',');
      if (id && nameEn && nameAr) governoratesToInsert.push({ id, nameEn, nameAr });
    }

    const citiesCsvPath = path.join(__dirname, '../../../data/locations/cities.csv');
    const citiesData = fs.readFileSync(citiesCsvPath, 'utf-8');
    const citiesLines = citiesData.trim().split('\n');

    const citiesToInsert: (typeof schema.cities.$inferInsert)[] = [];
    // "id","governorate_id","name_en","name_ar"
    for (let i = 1; i < citiesLines.length; i++) {
      const line = citiesLines[i].trim();
      if (!line) continue;
      const parts = line.split(',');
      const cleanParts = parts.map((p) => p.replace(/^"|"$/g, ''));
      const [id, governorateId, nameEn, nameAr] = cleanParts;

      if (id && governorateId && nameEn && nameAr) citiesToInsert.push({ id, governorateId, nameEn, nameAr });
    }

    console.log('Writing all inserts in one database transaction. A failure rolls back the entire run.');
    await db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL statement_timeout = 0`);
      await tx.execute(sql`SET LOCAL idle_in_transaction_session_timeout = 0`);

      if (countriesToInsert.length > 0) {
        await tx
          .insert(schema.countries)
          .values(countriesToInsert)
          .onConflictDoUpdate({
            target: schema.countries.id,
            set: {
              code: sql`excluded.code`,
              nameEn: sql`excluded.name_en`,
              nameAr: sql`excluded.name_ar`,
            },
          });
      }

      console.log(`Seeded ${countriesToInsert.length} countries.`);

      console.log('Seeding Governorates...');
      if (governoratesToInsert.length > 0) {
        await tx
          .insert(schema.governorates)
          .values(governoratesToInsert)
          .onConflictDoUpdate({
            target: schema.governorates.id,
            set: { nameEn: sql`excluded.name_en`, nameAr: sql`excluded.name_ar` },
          });
      }

      console.log(`Seeded ${governoratesToInsert.length} governorates.`);

      console.log('Seeding Cities...');
      const batchSize = 100;
      for (let i = 0; i < citiesToInsert.length; i += batchSize) {
        const batch = citiesToInsert.slice(i, i + batchSize);
        await tx
          .insert(schema.cities)
          .values(batch)
          .onConflictDoUpdate({
            target: schema.cities.id,
            set: {
              nameEn: sql`excluded.name_en`,
              nameAr: sql`excluded.name_ar`,
              governorateId: sql`excluded.governorate_id`,
            },
          });
      }

      console.log(`Seeded ${citiesToInsert.length} cities.`);
    });
  } catch (e) {
    console.error(e);
    console.error('Seed failed; all database changes from this run were rolled back.');
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

void main();
