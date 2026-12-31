import { build } from 'esbuild';
await build({ entryPoints: ['ui/app.js'], outfile: 'ui/dist/app.js', bundle: true, format: 'iife', target: 'chrome140', minify: true, logLevel: 'warning' });
