// One-shot fetch, for cron / CI:  npm run fetch
import { fetchAll } from './fetcher.js';
await fetchAll();
