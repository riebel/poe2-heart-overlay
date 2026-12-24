/** One file each for the overlay and for the table server, with everything they need. */
import { build } from 'esbuild';

await build({ entryPoints: { overlay: 'src/overlay.ts', 'table-server': 'src/table-server.ts' }, outdir: 'dist', outExtension: { '.js': '.mjs' },
  bundle: true, platform: 'node', format: 'esm', target: 'node22', legalComments: 'eof', logLevel: 'warning' });
