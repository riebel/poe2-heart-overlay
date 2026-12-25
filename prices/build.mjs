/** One file each for the overlay, the table server and its helper, with everything they need. */
import { build } from 'esbuild';

await build({ entryPoints: { overlay: 'src/overlay.ts', 'table-server': 'src/table-server.ts', helper: 'src/helper.ts' }, outdir: 'dist', outExtension: { '.js': '.mjs' },
  bundle: true, platform: 'node', format: 'esm', target: 'node22', legalComments: 'eof', logLevel: 'warning' });
