#!/bin/sh
set -e
cd "$(dirname "$0")/.."
node --input-type=module -e "
import { migrateUp } from './src/db/migrations.js';
import { runSeeds } from './src/db/seeds.js';
const db = { applied: [] };
console.log(migrateUp(db).length + ' steps, ' + runSeeds(db).length + ' rows');
"
