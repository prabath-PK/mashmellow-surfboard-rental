// Loads the project-root .env. Import this first in server.ts: ES modules run
// their imports in order, so settings such as DATA_DIR are in place before the
// database module reads them.
import path from 'node:path';
import dotenv from 'dotenv';

dotenv.config({ path: path.resolve(import.meta.dirname, '..', '.env'), quiet: true });
