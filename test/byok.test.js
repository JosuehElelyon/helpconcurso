// Frente D — Conectar própria IA (BYOK): criptografia AES-256-GCM, endpoints /me/ia, isolamento e roteamento em runText.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { criptografarChave, descriptografarChave, mascararChave } from '../src/lib/crypto-chaves.js';
import { hashPassword } from '../src/lib/auth.js';
import { one, many, pool } from '../src/db.js';
import { config } from '../src/config.js';
import * as Byok from '../src/services/byok.js';
import { runText, _resetBreakers } from '../src/ai/index.js';

const PORT = 3900 + Math.floor(Math.random() * 900);
const URL = `http://localhost:${PORT}`;
const RUN = Date.now().toString(36);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let srv, fakeOpenAiSrv, fakeOpenAiUrl;
const fakeCalls = [];
let userA, userB, cookieA = '', cookieB = '';

async function criarELogar(prefixo) {
  const email = `byok-${prefixo}-${RUN}@teste.com`;
  const u = await one(
    `INSERT INTO users (name, email, password_hash, role, plano, email_verified_at)
     VALUES ($1, $2, $3, 'USER', 'free', now()) RETURNING id, email`,
    [`BYOK ${prefixo}`, email, await hashPassword('SenhaForte1!')],
  );
  const r = await fetch(`${URL}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: 'SenhaForte1!' }),
  });
  assert.equal(r.status, 200);
  return { user: u, cookie: r.headers.get('set-cookie').split(';')[0] };
}

before(async () => {
  fakeOpenAiSrv = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      fakeCalls.push({ auth: req.headers.authorization || '', body: JSON.parse(raw || '{}') });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        id: 'chatcmpl-byok-test',
        choices: [{ message: { content: 'Resposta gerada com a chave BYOK do aluno.' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 15, completion_tokens: 9 },
      }));
    });
  });
  await new Promise((resolve) => fakeOpenAiSrv.listen(0, '127.0.0.1', resolve));
  const addr = fakeOpenAiSrv.address();
  fakeOpenAiUrl = `http://127.0.0.1:${addr.port}/v1`;

  srv = spawn(process.execPath, ['src/server.js'], {
    env: { ...process.env, PORT: String(PORT), APP_URL: URL, AI_MOCK: 'true', S3_DISABLED: 'true', SMTP_HOST: '', PROCESS_ROLE: 'api' },
  });
  for (let i = 0; i < 80; i++) {
    try { if ((await fetch(`${URL}/api/v1/health`)).ok) break; } catch {}
    await sleep(200);
  }

  ({ user: userA, cookie: cookieA } = await criarELogar('a'));
  ({ user: userB, cookie: cookieB } = await criarELogar('b'));
});

after(async () => {
  srv?.kill();
  await new Promise((resolve) => (fakeOpenAiSrv ? fakeOpenAiSrv.close(resolve) : resolve()));
  await pool.end();
});

test('criptografia AES-256-GCM preserva segredo, detecta adulteração e mascara corretamente', () => {
  const segredo = 'segredo-super-forte-com-mais-de-32-chars!!';
  const original = 'sk-ant-api03-exemplo-super-secreto-9876';
  const enc1 = criptografarChave(original, segredo);
  const enc2 = criptografarChave(original, segredo);
  assert.notEqual(enc1, enc2, 'IV aleatório deve gerar ciphertexts distintos');
  assert.equal(descriptografarChave(enc1, segredo), original);
  assert.equal(descriptografarChave(enc2, segredo), original);

  const partes = enc1.split(':');
  partes[3] = Buffer.from('adulterado').toString('base64');
  assert.throws(() => descriptografarChave(partes.join(':'), segredo));

  const mask = mascararChave(original);
  assert.ok(mask.startsWith('sk-ant'));
  assert.ok(mask.endsWith('9876'));
  assert.ok(!mask.includes('super-secreto'));
});

test('API /me/ia gerencia chaves BYOK sem nunca devolver segredo em claro nem cruzar usuários', async () => {
  const segredoA = 'sk-proj-chave-secreta-usuario-a-1111';
  const putRes = await fetch(`${URL}/api/v1/me/ia`, {
    method: 'PUT',
    headers: { cookie: cookieA, 'content-type': 'application/json' },
    body: JSON.stringify({ provider: 'openai', apiKey: segredoA, modeloPreferido: 'gpt-4o-mini', active: true }),
  });
  assert.equal(putRes.status, 200);
  const putBody = await putRes.json();
  assert.equal(putBody.key.provider, 'openai');
  assert.ok(!JSON.stringify(putBody).includes(segredoA), 'segredo em claro não pode vazar na resposta HTTP');
  assert.ok(putBody.key.keyMask.endsWith('1111'));
  assert.ok(Array.isArray(putBody.conta?.iaConfig?.keys));

  const testRes = await fetch(`${URL}/api/v1/me/ia/testar`, {
    method: 'POST',
    headers: { cookie: cookieA, 'content-type': 'application/json' },
    body: JSON.stringify({ provider: 'openai' }),
  });
  assert.equal(testRes.status, 200);
  const testBody = await testRes.json();
  assert.equal(testBody.resultado.ok, true);
  assert.ok(!JSON.stringify(testBody).includes(segredoA));

  const listB = await fetch(`${URL}/api/v1/me/ia`, { headers: { cookie: cookieB } });
  assert.equal(listB.status, 200);
  const bodyB = await listB.json();
  assert.equal(bodyB.keys.length, 0, 'usuário B não enxerga chave do usuário A');

  const invalidRes = await fetch(`${URL}/api/v1/me/ia`, {
    method: 'PUT',
    headers: { cookie: cookieA, 'content-type': 'application/json' },
    body: JSON.stringify({ provider: 'openai', apiKey: 'curta' }),
  });
  assert.equal(invalidRes.status, 400);

  const pauseRes = await fetch(`${URL}/api/v1/me/ia/openai`, {
    method: 'PATCH',
    headers: { cookie: cookieA, 'content-type': 'application/json' },
    body: JSON.stringify({ active: false }),
  });
  assert.equal(pauseRes.status, 200);
  assert.equal((await pauseRes.json()).key.active, false);

  const delRes = await fetch(`${URL}/api/v1/me/ia/openai`, {
    method: 'DELETE',
    headers: { cookie: cookieA },
  });
  assert.equal(delRes.status, 200);
  assert.equal((await delRes.json()).keys.length, 0);
});

test('runText roteia para cliente isolado por usuário com BYOK e ignora teto de gasto da plataforma', async () => {
  const chaveA = 'sk-proj-token-isolado-aaaa-9901';
  const chaveB = 'sk-proj-token-isolado-bbbb-9902';
  await Byok.salvarChaveIa(userA.id, { provider: 'openai', apiKey: chaveA, modeloPreferido: 'gpt-4o-mini', active: true });
  await Byok.salvarChaveIa(userB.id, { provider: 'openai', apiKey: chaveB, modeloPreferido: 'gpt-4o-mini', active: true });

  const prevMock = config.ai.mock;
  const prevBaseUrl = config.ai.baseUrls.openai;
  const prevKey = config.ai.keys.openai;
  const prevLimite = config.ai.limiteUsdDia;

  try {
    config.ai.mock = false;
    config.ai.baseUrls.openai = fakeOpenAiUrl;
    config.ai.keys.openai = undefined;
    config.ai.limiteUsdDia = 0.000001;
    _resetBreakers();
    fakeCalls.length = 0;

    const outA = await runText('generate', { prompt: 'Teste BYOK A', userId: userA.id, maxTokens: 64 });
    assert.equal(outA.byok, true);
    assert.equal(outA.provider, 'openai');
    assert.equal(outA.model, 'gpt-4o-mini');
    assert.equal(fakeCalls[0].auth, `Bearer ${chaveA}`);

    const outB = await runText('generate', { prompt: 'Teste BYOK B', userId: userB.id, maxTokens: 64 });
    assert.equal(outB.byok, true);
    assert.equal(fakeCalls[1].auth, `Bearer ${chaveB}`);

    let logs = [];
    for (let i = 0; i < 20; i++) {
      logs = await many(
        `SELECT user_id, provider, byok FROM ai_usage WHERE user_id IN ($1, $2) AND byok = true ORDER BY created_at DESC`,
        [userA.id, userB.id],
      );
      if (logs.length >= 2) break;
      await sleep(50);
    }
    assert.equal(logs.length, 2);
  } finally {
    config.ai.mock = prevMock;
    config.ai.baseUrls.openai = prevBaseUrl;
    config.ai.keys.openai = prevKey;
    config.ai.limiteUsdDia = prevLimite;
  }
});
