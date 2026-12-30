// The programs the image brings start on the machine it was built for.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

test('yt-dlp starts', { skip: !process.env.YTDLP && 'not in the image (no YTDLP)' }, () => {
  const r = spawnSync(process.env.YTDLP, ['--version'], { encoding: 'utf8' });
  assert.equal(r.status, 0, `${process.arch}: ${r.error?.message || r.stderr}`);
});
