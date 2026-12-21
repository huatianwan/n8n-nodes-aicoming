import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const { Aicoming } = require(path.join(ROOT, 'dist/nodes/Aicoming/Aicoming.node.js'));
const { AicomingApi } = require(path.join(ROOT, 'dist/credentials/AicomingApi.credentials.js'));

function makeMockCtx(params, baseUrl, items = [{ json: {} }], binaryBuffers = {}) {
  return {
    getInputData: () => items,
    getCredentials: async () => ({ apiKey: 'sk-test-123', baseUrl }),
    getNode: () => ({ name: 'AIComing', type: 'n8n-nodes-aicoming.aicoming' }),
    getNodeParameter: (name, _i, fallback) => (Object.prototype.hasOwnProperty.call(params, name) ? params[name] : fallback),
    continueOnFail: () => false,
    helpers: {
      getBinaryDataBuffer: async (_i, prop) => binaryBuffers[prop],
      prepareBinaryData: async (buf, fileName, mimeType) => ({
        fileName,
        mimeType,
        bytes: buf.length,
        data: buf.toString('base64'),
      }),
    },
  };
}

test('package manifest & credentials integrity', () => {
  assert.ok(pkg.keywords.includes('n8n-community-node-package'));
  for (const rel of [...pkg.n8n.credentials, ...pkg.n8n.nodes]) {
    assert.ok(fs.existsSync(path.join(ROOT, rel)), `Missing compiled artifact: ${rel}`);
  }
  assert.ok(fs.existsSync(path.join(ROOT, 'dist/nodes/Aicoming/aicoming.svg')));
  const cred = new AicomingApi();
  assert.equal(cred.name, 'aicomingApi');
  const baseProp = cred.properties.find((p) => p.name === 'baseUrl');
  assert.equal(baseProp.default, 'https://api.gptcoming.cn/v1');
  assert.equal(cred.test.request.url, '/models');

  // Verify bundled workflows parse as valid JSON
  for (const wf of ['kling-seedance-video-pipeline.json', 'portrait-asset-to-video.json']) {
    const parsed = JSON.parse(fs.readFileSync(path.join(ROOT, 'workflows', wf), 'utf8'));
    assert.ok(Array.isArray(parsed.nodes) && parsed.nodes.length >= 2);
  }
});

test('all 6 resources work end-to-end against local mock HTTP server', async (t) => {
  let videoPollCount = 0;
  let assetPollCount = 0;
  let sawMultipart = false;
  let lastAuth = '';

  const srv = http.createServer(async (req, res) => {
    lastAuth = req.headers.authorization || '';
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const rawBody = Buffer.concat(chunks);
    const json = (code, obj) => {
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify(obj));
    };

    if (req.method === 'POST' && req.url === '/v1/videos') {
      const b = JSON.parse(rawBody.toString('utf8'));
      if (b.prompt === 'FAIL_ME') return json(200, { id: 'task_fail', status: 'queued' });
      assert.equal(b.model, 'seedance-2.5');
      assert.deepEqual(b.image_urls, ['asset://aic_abc']);
      return json(200, { id: 'task_123', status: 'queued', progress: 0 });
    }
    if (req.method === 'GET' && req.url === '/v1/videos/task_fail') {
      return json(200, { id: 'task_fail', status: 'failed', error: { message: 'policy_violation' } });
    }
    if (req.method === 'GET' && req.url === '/v1/videos/task_123') {
      videoPollCount += 1;
      if (videoPollCount < 2) return json(200, { id: 'task_123', status: 'in_progress', progress: 50 });
      return json(200, {
        id: 'task_123',
        status: 'completed',
        model: 'seedance-2.5',
        metadata: { video_url: 'https://cdn.example.com/task_123.mp4' },
      });
    }
    if (req.method === 'GET' && req.url === '/v1/videos/task_123/content') {
      res.writeHead(200, { 'content-type': 'video/mp4' });
      return res.end(Buffer.from('FAKE_MP4_BYTES'));
    }
    if (req.method === 'POST' && req.url === '/v1/assets') {
      const ct = String(req.headers['content-type'] || '');
      if (ct.includes('multipart/form-data')) {
        sawMultipart = true;
        assert.ok(rawBody.toString('utf8').includes('character_bin'));
        return json(200, { code: 0, data: { id: 'aic_bin', asset_url: 'asset://aic_bin', status: 'active' } });
      }
      assetPollCount = 0;
      return json(200, { code: 0, data: { id: 'aic_abc', asset_url: 'asset://aic_abc', status: 'processing' } });
    }
    if (req.method === 'GET' && req.url === '/v1/assets/aic_abc') {
      assetPollCount += 1;
      return json(200, {
        code: 0,
        data: { id: 'aic_abc', asset_url: 'asset://aic_abc', status: assetPollCount >= 2 ? 'active' : 'processing' },
      });
    }
    if (req.method === 'POST' && req.url === '/v1/chat/completions') {
      return json(200, { model: 'deepseek-v4.1-flash', choices: [{ message: { content: 'Hello n8n!' } }], usage: { total_tokens: 12 } });
    }
    if (req.method === 'POST' && req.url === '/v1/images/generations') {
      return json(200, { data: [{ url: `http://127.0.0.1:${srv.address().port}/img.png` }] });
    }
    if (req.method === 'GET' && req.url === '/img.png') {
      res.writeHead(200, { 'content-type': 'image/png' });
      return res.end(Buffer.from('PNG_DATA'));
    }
    if (req.method === 'POST' && req.url === '/v1/audio/speech') {
      res.writeHead(200, { 'content-type': 'audio/mpeg' });
      return res.end(Buffer.from('MP3_DATA'));
    }
    if (req.method === 'GET' && req.url === '/v1/models') {
      return json(200, {
        data: [
          { slug: 'kling-4.5', type: 'video', category: 'video' },
          { slug: 'deepseek-v4.1-flash', type: 'chat', category: 'text' },
        ],
      });
    }
    return json(404, { error: 'not found' });
  });

  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => new Promise((r) => srv.close(r)));
  const baseUrl = `http://127.0.0.1:${srv.address().port}/v1`;
  const node = new Aicoming();

  // 1. asset.uploadFromUrl (processing -> active)
  const [assetOut] = await node.execute.call(
    makeMockCtx({ resource: 'asset', operation: 'uploadFromUrl', imageUrl: 'https://example.com/a.jpg', assetName: 'char1', waitForActive: true, pollIntervalSeconds: 0.05, maxWaitSeconds: 10 }, baseUrl),
  );
  assert.equal(assetOut[0].json.asset_url, 'asset://aic_abc');
  assert.equal(assetOut[0].json.status, 'active');
  assert.equal(lastAuth, 'Bearer sk-test-123');

  // 2. asset.uploadBinary (multipart)
  const [assetBinOut] = await node.execute.call(
    makeMockCtx(
      { resource: 'asset', operation: 'uploadBinary', binaryPropertyName: 'data', assetName: 'character_bin', waitForActive: true },
      baseUrl,
      [{ json: {}, binary: { data: { mimeType: 'image/jpeg', fileName: 'face.jpg' } } }],
      { data: Buffer.from('FAKE_JPG') },
    ),
  );
  assert.equal(sawMultipart, true);
  assert.equal(assetBinOut[0].json.asset_url, 'asset://aic_bin');

  // 3. video.generate (submit -> poll -> /content binary)
  const [vidOut] = await node.execute.call(
    makeMockCtx({
      resource: 'video',
      operation: 'generate',
      videoModel: 'seedance-2.5',
      prompt: 'test clip',
      resolution: '720p',
      seconds: 5,
      imageUrls: 'asset://aic_abc',
      waitForCompletion: true,
      pollIntervalSeconds: 0.05,
      maxWaitSeconds: 10,
      downloadBinary: true,
      binaryPropertyName: 'video',
    }, baseUrl),
  );
  assert.equal(vidOut[0].json.video_url, 'https://cdn.example.com/task_123.mp4');
  assert.equal(vidOut[0].binary.video.mimeType, 'video/mp4');
  assert.equal(Buffer.from(vidOut[0].binary.video.data, 'base64').toString('utf8'), 'FAKE_MP4_BYTES');

  // 4. video.generate failed task throws clear error
  await assert.rejects(
    () => node.execute.call(makeMockCtx({ resource: 'video', operation: 'generate', videoModel: 'seedance-2.5', prompt: 'FAIL_ME', resolution: '720p', seconds: 5, waitForCompletion: true, pollIntervalSeconds: 0.05, maxWaitSeconds: 10 }, baseUrl)),
    /policy_violation/,
  );

  // 5. chat.complete
  const [chatOut] = await node.execute.call(
    makeMockCtx({ resource: 'chat', operation: 'complete', chatModel: 'deepseek-v4.1-flash', userMessage: 'Hi' }, baseUrl),
  );
  assert.equal(chatOut[0].json.content, 'Hello n8n!');

  // 6. image.generate + binary
  const [imgOut] = await node.execute.call(
    makeMockCtx({ resource: 'image', operation: 'generate', imageModel: 'doubao-seedream-5-0-lite', imagePrompt: 'cat', downloadBinary: true }, baseUrl),
  );
  assert.equal(Buffer.from(imgOut[0].binary.data.data, 'base64').toString('utf8'), 'PNG_DATA');

  // 7. audio.speech binary
  const [audOut] = await node.execute.call(
    makeMockCtx({ resource: 'audio', operation: 'speech', audioModel: 'eleven-v4', speechInput: 'Hello' }, baseUrl),
  );
  assert.equal(Buffer.from(audOut[0].binary.data.data, 'base64').toString('utf8'), 'MP3_DATA');

  // 8. model.list filter
  const [modOut] = await node.execute.call(
    makeMockCtx({ resource: 'model', operation: 'list', modelCategory: 'video' }, baseUrl),
  );
  assert.equal(modOut[0].json.count, 1);
  assert.equal(modOut[0].json.models[0].slug, 'kling-4.5');
});

test('all curated dropdown model slugs exist in live aicoming.top/api/v1/models', async () => {
  const node = new Aicoming();
  const dropdownSlugs = node.description.properties
    .filter((p) => ['videoModel', 'chatModel', 'imageModel', 'audioModel'].includes(p.name))
    .flatMap((p) => p.options.map((o) => o.value))
    .filter((v) => v !== '__custom__');

  const res = await fetch('https://aicoming.top/api/v1/models', { signal: AbortSignal.timeout(15_000) });
  assert.equal(res.status, 200);
  const json = await res.json();
  const liveSlugs = new Set((json.data || []).map((m) => m.slug));
  const missing = dropdownSlugs.filter((s) => !liveSlugs.has(s));
  assert.deepEqual(missing, [], `Missing live slugs: ${missing.join(', ')}`);
});
