#!/usr/bin/env node
// Rewrites apiBaseUrl in src/environments/environment.prod.ts (the build bundled into the APK/IPA).
// Usage:
//   npm run set-api-url -- https://my-project.vercel.app
//   $env:API_BASE_URL = 'https://my-project.vercel.app'; npm run set-api-url     (PowerShell)
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const fail = (msg) => {
  console.error(msg);
  process.exit(1);
};

const raw = (process.argv[2] || process.env.API_BASE_URL || '').trim();
if (!raw)
  fail('Usage: npm run set-api-url -- <https://your-project.vercel.app>  (or set API_BASE_URL)');
if (/[<>]/.test(raw)) fail(`"${raw}" still contains a placeholder: use your real deployment URL.`);
if (!/^https?:\/\/[^\s'"`]+$/.test(raw)) fail(`Not an http(s) URL: ${raw}`);

// Accept what people paste from the browser: trailing slashes, /api/v1, /docs, /health...
const url = new URL(raw);
const normalized = `${url.protocol}//${url.host}`;
if (
  url.pathname.replace(/\/+$/, '') &&
  !/^\/(api(\/v1)?|docs|health(\/\w+)?)\/?$/.test(url.pathname)
) {
  fail(`Expected the API root (e.g. https://x.vercel.app), got a path: ${url.pathname}`);
}
if (
  url.protocol === 'http:' &&
  !/^(localhost|10\.|127\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(url.hostname)
) {
  console.warn(
    `Warning: plain http for a public host (${url.hostname}). Hosted backends should be https.`,
  );
}

const file = fileURLToPath(new URL('../src/environments/environment.prod.ts', import.meta.url));
const source = readFileSync(file, 'utf8');
const pattern = /apiBaseUrl:\s*'[^']*'/;
if (!pattern.test(source)) fail(`apiBaseUrl not found in ${file}`);
writeFileSync(file, source.replace(pattern, `apiBaseUrl: '${normalized}'`));
console.log(`environment.prod.ts apiBaseUrl -> ${normalized}`);
