/**
 * The admin area's requests from the command line, for the admin (or their
 * Claude) on the server: run it in the container, next to the live database.
 *
 *   docker exec -w /app offlinepress node server/admin-cli.js requests [--all]
 *   docker exec -w /app offlinepress node server/admin-cli.js add <request id> [<link or feed>]
 *   docker exec -w /app offlinepress node server/admin-cli.js decline <request id> [<note for the person>]
 *   docker exec -w /app offlinepress node server/admin-cli.js defaults            the default sources, as sources.json has them
 *   docker exec -w /app offlinepress node server/admin-cli.js remove-default <source id>   and all its data
 *
 * "add" goes through the same checks as the app (robots.txt, blocks, limits):
 * it never adds what the server may not read. Without a link it tries the one
 * the person pasted again. Prints JSON.
 */
import { listRequests, answerRequest, firstFetches, listDefaults, removeDefault } from './sources.js';

const [cmd, id, ...rest] = process.argv.slice(2);
const print = (x) => console.log(JSON.stringify(x, null, 2));
let code = 0;
if (cmd === 'requests') {
  print(listRequests(rest.includes('--all') || id === '--all'));
} else if ((cmd === 'add' || cmd === 'decline') && id) {
  const [status, out] = await answerRequest(id, cmd === 'add' ? { action: 'add', ...(/^[\w-]+$/.test(rest[0] || '') ? { source: rest[0] } : { url: rest[0] }), note: rest.slice(1).join(' ') } : { action: 'decline', note: rest.join(' ') });
  print({ status, ...out });
  if (status >= 400) code = 1;
  await firstFetches(); // a new source's first articles, before we go
} else if (cmd === 'defaults') {
  print(listDefaults());
} else if (cmd === 'remove-default' && id) {
  const [status, out] = removeDefault(id);
  print({ status, ...out });
  if (status >= 400) code = 1;
} else {
  console.error('usage: admin-cli.js defaults | remove-default <source id> | requests [--all] | add <request id> [<link, or id of a default source> [<message>]] | decline <request id> [<note>]');
  code = 2;
}
process.exit(code); // the imports keep the process alive
