const request = require('supertest');
const app = require('../app.cjs');
const { ensureDbInit, db } = require('../config/db.cjs');
const { invalidateGlossaryCache } = require('../services/glossaryCache.cjs');

describe('AI Translation & Glossary Interception (/api/projects/:projectId/ai-translate)', () => {
  let adminToken = '';
  const testTableId = 'gt-unit-test-' + Date.now();

  beforeAll(async () => {
    await ensureDbInit();

    const adminRes = await request(app)
      .post('/api/auth/login')
      .send({ username: 'wangzhaoyun', password: 'magene123' });
    adminToken = adminRes.body.token;

    // Seed a glossary table and term
    await db.run(
      "INSERT OR IGNORE INTO glossary_tables (id, project_id, table_name, created_at) VALUES ($1, 'proj-default', '测试术语表', datetime('now'))",
      [testTableId]
    );

    await db.run(
      `INSERT OR IGNORE INTO glossary_terms (id, table_id, cn_term, en_term, description, created_at, fields)
       VALUES ('gt-term-1', $1, '踏频传感器', 'Cadence Sensor', '骑行测量配件', datetime('now'), '{"所在页面":"主界面"}')`,
      [testTableId]
    );
  });

  it('should intercept exact glossary match and return local translation directly (bypass AI)', async () => {
    const res = await request(app)
      .post('/api/projects/proj-default/ai-translate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        inputs: {
          kw: 'KW_CADENCE_SENSOR',
          chinese: '踏频传感器',
          target_languages: 'EN（英文）'
        }
      });

    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('_source', 'tm');
    expect(res.body['EN（英文）']).toBe('Cadence Sensor');
  });

  it('should fall through to Dify when exact glossary match lacks the requested language (e.g. Thai)', async () => {
    await db.run(
      `INSERT OR IGNORE INTO glossary_terms (id, table_id, cn_term, en_term, description, created_at, fields)
       VALUES ('gt-term-close', $1, '关闭', 'close', '', datetime('now'), '{"EN（英文）":"close","FR（法）":"fermer"}')`,
      [testTableId]
    );
    invalidateGlossaryCache('proj-default');

    const origFetch = global.fetch;
    let calledDifyInputs = null;
    global.fetch = async (url, opts) => {
      if (typeof url === 'string' && url.includes('/workflows/run')) {
        const body = JSON.parse(opts.body);
        calledDifyInputs = body.inputs;
        const sse = 'data: ' + JSON.stringify({
          event: 'workflow_finished',
          data: { status: 'succeeded', outputs: { text: '{"TH":"ปิด"}' } },
        }) + '\n\n';
        const encoder = new TextEncoder();
        return {
          ok: true,
          body: new ReadableStream({
            start(controller) {
              controller.enqueue(encoder.encode(sse));
              controller.close();
            },
          }),
        };
      }
      return origFetch(url, opts);
    };

    try {
      const res = await request(app)
        .post('/api/projects/proj-default/ai-translate')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          inputs: {
            KW: 'KW_OFF',
            text: '关闭',
            target_languages: '泰语',
            existing_translations: { 'EN（英文）': 'off' },
          },
        });

      expect(res.status).toBe(200);
      expect(calledDifyInputs).toBeTruthy();
      expect(calledDifyInputs.target_languages).toBe('泰语');
      expect(res.body.TH).toBe('ปิด');
      expect(res.body._source).not.toBe('tm');
    } finally {
      global.fetch = origFetch;
    }
  });

  it('should fall through to Dify for missing Finnish and Turkish and merge with partial glossary hit', async () => {
    invalidateGlossaryCache('proj-default');

    const origFetch = global.fetch;
    let calledDifyInputs = null;
    global.fetch = async (url, opts) => {
      if (typeof url === 'string' && url.includes('/workflows/run')) {
        const body = JSON.parse(opts.body);
        calledDifyInputs = body.inputs;
        const sse = 'data: ' + JSON.stringify({
          event: 'workflow_finished',
          data: { status: 'succeeded', outputs: { text: '{"FI":"Sulje","Turkish":"Kapat"}' } },
        }) + '\n\n';
        const encoder = new TextEncoder();
        return {
          ok: true,
          body: new ReadableStream({
            start(controller) {
              controller.enqueue(encoder.encode(sse));
              controller.close();
            },
          }),
        };
      }
      return origFetch(url, opts);
    };

    try {
      const res = await request(app)
        .post('/api/projects/proj-default/ai-translate')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          inputs: {
            KW: 'KW_OFF',
            text: '关闭',
            target_languages: 'EN（英文）,芬兰语,土耳其语',
          },
        });

      expect(res.status).toBe(200);
      expect(calledDifyInputs).toBeTruthy();
      expect(calledDifyInputs.target_languages).toBe('芬兰语,土耳其语');
      expect(res.body['EN（英文）']).toBe('close');
      expect(res.body.FI).toBe('Sulje');
      expect(res.body.Turkish).toBe('Kapat');
      expect(res.body._source).toBe('tm+ai');
    } finally {
      global.fetch = origFetch;
    }
  });

  it('should preserve double-backslash \\\\n in AI translation output via placeholder protection', async () => {
    const origFetch = global.fetch;
    let sentTextToDify = '';
    global.fetch = async (url, opts) => {
      if (typeof url === 'string' && url.includes('/workflows/run')) {
        const body = JSON.parse(opts.body);
        sentTextToDify = body.inputs.text;
        const sse = 'data: ' + JSON.stringify({
          event: 'workflow_finished',
          data: {
            status: 'succeeded',
            outputs: {
              text: JSON.stringify({
                'EN（英文）': sentTextToDify.replace('蜂鸣器 – 短鸣开始重置，长鸣确认完成', 'Buzzer – short beep'),
              }),
            },
          },
        }) + '\n\n';
        const encoder = new TextEncoder();
        return {
          ok: true,
          body: new ReadableStream({
            start(controller) {
              controller.enqueue(encoder.encode(sse));
              controller.close();
            },
          }),
        };
      }
      return origFetch(url, opts);
    };

    try {
      const sourceText = '蜂鸣器 – 短鸣开始重置，长鸣确认完成 \\\\n 3.如果设备曾与当前手机配对';
      const res = await request(app)
        .post('/api/projects/proj-default/ai-translate')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          inputs: {
            KW: 'KW_BUZZER_RESET',
            text: sourceText,
            target_languages: 'EN（英文）',
          },
        });

      expect(res.status).toBe(200);
      expect(sentTextToDify).toContain('[[GH_ESC_0]]');
      expect(sentTextToDify).not.toContain('\\\\n');
      expect(res.body['EN（英文）']).toBe('Buzzer – short beep \\\\n 3.如果设备曾与当前手机配对');
    } finally {
      global.fetch = origFetch;
    }
  });

  it('should generate KW correctly using backend helper endpoint', async () => {
    const origFetch = global.fetch;
    global.fetch = async (url) => {
      if (typeof url === 'string' && url.includes('translate.googleapis.com')) {
        return {
          ok: true,
          json: async () => [[['Heart Rate Monitor']]]
        };
      }
      return origFetch(url);
    };

    try {
      const res = await request(app)
        .post('/api/projects/proj-default/generate-kw')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ text: '心率带' });

      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('kw');
      expect(res.body.kw).toBe('KW_HEART_RATE_MONITOR');
    } finally {
      global.fetch = origFetch;
    }
  });
});
