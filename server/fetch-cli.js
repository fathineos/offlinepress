// One-shot fetch, for cron / CI:  npm run fetch
import { fetchAll } from './fetcher.js';
import { importDefaults } from './sources.js';
importDefaults();
await fetchAll();
