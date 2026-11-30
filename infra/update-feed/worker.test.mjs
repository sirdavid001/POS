/* global Request, Response */
import assert from 'node:assert/strict';
import test from 'node:test';
import { handleUpdateFeed } from './worker.mjs';

const root = 'https://downloads.quickpos.com.ng';
const legacy = 'https://downloads.quickpos.name.ng';
const slug = 'v1.0.12';
const version = slug.slice(1);
const releases = 'https://github.com/sirdavid001/POS/releases/download/' + slug + '/';
const exe = 'QuickPOS-Setup-1.0.12.exe';
const appImage = 'QuickPOS-1.0.12-x86_64.AppImage';
const files = ['QuickPOS-1.0.12.apk', 'QuickPOS-1.0.12-arm64.dmg', appImage, exe, 'latest.yml', 'latest-linux.yml'];
const upstream = {
  tag_name: slug,
  body: '<img src=x onerror=alert(1)>',
  assets: files.map((name) => ({ name, browser_download_url: releases + name, digest: 'sha256:' + 'a'.repeat(64), size: 100 })),
};
const send = (url, method = 'GET', fetcher = mockFetch) => handleUpdateFeed(new Request(url, { method }), fetcher);
async function mockFetch(url, options = {}) {
  if (url.startsWith('https://api.github.com/')) return Response.json(upstream);
  if (url === releases + 'latest.yml') return new Response('version: 1.0.12\npath: ' + exe + '\n');
  if (url === releases + 'latest-linux.yml') return new Response('version: 1.0.12\npath: ' + appImage + '\n');
  if ([...files, exe + '.blockmap'].some(name => url === releases + name)) {
    const partial = options.headers?.Range === 'bytes=0-3';
    return new Response(options.method === 'HEAD' ? null : 'test', {
      status: partial ? 206 : 200,
      headers: { 'Accept-Ranges': 'bytes', 'Content-Length': '4', ...(partial ? { 'Content-Range': 'bytes 0-3/100' } : {}) },
    });
  }
  throw new Error('Unexpected upstream request');
}

test('serves the manifest on both existing update hosts, with public CORS and safe release text', async () => {
  for (const host of [root, legacy]) {
    const result = await send(host + '/latest.json');
    assert.equal(result.status, 200);
    assert.equal(result.headers.get('Access-Control-Allow-Origin'), '*');
    const value = await result.json();
    assert.equal(value.version, '1.0.12');
    assert.equal(value.releases.length, 5);
    assert.equal(value.releases.find(item => item.platform === 'ios').file_type, 'PWA');
    assert.equal(value.releases.find(item => item.platform === 'android').sha256.length, 64);
    assert(value.releases.filter(item => item.platform !== 'ios').every(item => item.url.startsWith(root + '/releases/' + version + '/')));
    assert(!JSON.stringify(value).includes('onerror'));
  }
});

test('keeps Windows metadata and installer downloads on the QuickPOS host', async () => {
  const yaml = await send(root + '/desktop/windows/latest.yml');
  assert.match(await yaml.text(), /^version: 1\.0\.12/);
  for (const name of [exe, exe + '.blockmap']) {
    const result = await send(root + '/desktop/windows/' + name);
    assert.equal(result.status, 200);
    assert.equal(result.headers.get('Location'), null);
    assert.equal(result.headers.get('Content-Disposition'), `attachment; filename="${name}"`);
    assert.equal(await result.text(), 'test');
  }
});

test('keeps the Linux updater metadata and package on the QuickPOS host', async () => {
  const meta = await send(root + '/desktop/linux/latest-linux.yml');
  assert.equal(meta.status, 200);
  assert.match(await meta.text(), /path: QuickPOS-1\.0\.12-x86_64\.AppImage/);
  const file = await send(root + '/desktop/linux/' + appImage);
  assert.equal(file.status, 200);
  assert.equal(file.headers.get('Location'), null);
  assert.equal(await file.text(), 'test');
});

test('streams branded installers and forwards byte ranges', async () => {
  const path = `/releases/${version}/QuickPOS-${version}.apk`;
  const result = await handleUpdateFeed(new Request(root + path, { headers: { Range: 'bytes=0-3', Cookie: 'private=value' } }), (url, options) => {
    assert.deepEqual(options.headers, { Range: 'bytes=0-3' });
    assert.equal(options.redirect, 'follow');
    return mockFetch(url, options);
  });
  assert.equal(result.status, 206);
  assert.equal(result.headers.get('Content-Range'), 'bytes 0-3/100');
  assert.equal(await result.text(), 'test');
  const head = await send(root + path, 'HEAD');
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
});

test('does not accept alternate asset origins, unverified assets, arbitrary paths, or methods', async () => {
  const upstreamBad = { ...upstream, assets: [
    { ...upstream.assets[0], browser_download_url: 'https://example.com/installer' },
    { ...upstream.assets[1], digest: null },
    upstream.assets[3],
  ] };
  const read = await send(root + '/latest.json', 'GET', async () => Response.json(upstreamBad));
  assert.deepEqual((await read.json()).releases.map(x => x.platform), ['windows', 'ios']);
  const unused = () => { throw new Error('Must not fetch upstream'); };
  assert.equal((await send(root + '/desktop/windows/fake.exe', 'GET', unused)).status, 404);
  assert.equal((await send(root + '/releases/9.1.0/QuickPOS-1.0.12.apk', 'GET', unused)).status, 404);
  assert.equal((await send(root + '/latest.json', 'POST', unused)).status, 405);
  assert.equal((await send(root + '/latest.json', 'OPTIONS', unused)).status, 204);
  assert.equal(await (await send(root + '/latest.json', 'HEAD')).text(), '');
});

test('returns a noncacheable retry response on an invalid or unreachable release', async () => {
  const bad = await send(root + '/latest.json', 'GET', async () => Response.json({ ...upstream, prerelease: true }));
  assert.equal(bad.status, 503);
  assert.equal(bad.headers.get('Cache-Control'), 'no-store');
  const offline = await send(root + '/latest.json', 'GET', async () => { throw new Error('offline'); });
  assert.equal(offline.status, 503);
});
