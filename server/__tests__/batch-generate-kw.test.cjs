const request = require('supertest');
const app = require('../app.cjs');
const { ensureDbInit, db } = require('../config/db.cjs');
const { generateKwHelper, formatKw, resolveUniqueKw } = require('../services/difyService.cjs');

describe('KW Generation & Batch KW API (/api/projects/:projectId/generate-kw, /api/tables/:tableId/batch-generate-kw)', () => {
  let adminToken = '';
  const testVersionId = 'ver-kw-test-' + Date.now();
  const testVersionName = 'KW批量测试表_' + Date.now();

  beforeAll(async () => {
    await ensureDbInit();

    const adminRes = await request(app)
      .post('/api/auth/login')
      .send({ username: 'wangzhaoyun', password: 'magene123' });
    adminToken = adminRes.body.token;

    await db.run(
      "INSERT INTO versions (id, project_id, version_name, created_at) VALUES ($1, 'proj-default', $2, datetime('now'))",
      [testVersionId, testVersionName]
    );

    await db.run(
      "INSERT INTO terms (id, version_id, kw, context, owner, zh_cn, translations, translations_meta, created_at, updated_at, is_locked, sort_order, status) VALUES ($1, $2, '__EMPTY_KW_1__', '页面1', '王赵云', '重试', '{\"EN（英文）\":\"Retry\"}', '{}', datetime('now'), datetime('now'), 0, 1, 'DRAFT')",
      ['term-kw-1-' + Date.now(), testVersionId]
    );

    await db.run(
      "INSERT INTO terms (id, version_id, kw, context, owner, zh_cn, translations, translations_meta, created_at, updated_at, is_locked, sort_order, status) VALUES ($1, $2, '__EMPTY_KW_2__', '页面2', '王赵云', '配对成功', '{\"EN（英文）\":\"Pairing Successful\"}', '{}', datetime('now'), datetime('now'), 0, 2, 'DRAFT')",
      ['term-kw-2-' + Date.now(), testVersionId]
    );

    await db.run(
      "INSERT INTO terms (id, version_id, kw, context, owner, zh_cn, translations, translations_meta, created_at, updated_at, is_locked, sort_order, status) VALUES ($1, $2, 'KW_EXISTING_CUSTOM', '页面3', '王赵云', '心率', '{\"EN（英文）\":\"Heart Rate\"}', '{}', datetime('now'), datetime('now'), 0, 3, 'APPROVED')",
      ['term-kw-3-' + Date.now(), testVersionId]
    );
  });

  describe('generateKwHelper & formatKw Unit Logic', () => {
    it('formatKw should follow smart 3-word rule, strip filler words on long phrases, and keep short labels intact', () => {
      expect(formatKw('Retry')).toBe('KW_RETRY');
      expect(formatKw('Turn on Bluetooth')).toBe('KW_TURN_ON_BLUETOOTH');
      expect(formatKw('Please confirm on phone')).toBe('KW_CONFIRM_PHONE');
      expect(formatKw('Please remove the power meter before connecting again')).toBe('KW_REMOVE_POWER_METER');
      expect(formatKw('Do not turn off the power')).toBe('KW_NOT_TURN_OFF');
      expect(formatKw("Don't disconnect the sensor now")).toBe('KW_DONT_DISCONNECT_SENSOR');
      expect(formatKw('Battery is %d% low, please charge')).toBe('KW_BATTERY_LOW_CHARGE');
      expect(formatKw('The and of to')).toBe('KW_THE_AND_OF');
      expect(formatKw('KW_SPEED')).toBe('KW_SPEED');
      expect(formatKw('pairing-successful!')).toBe('KW_PAIRING_SUCCESSFUL');
      // 超长单词避免突破主体长度上限
      expect(formatKw('Supercalifragilisticexpialidociousextraordinary')).toHaveLength(3 + 36);
    });

    it('resolveUniqueKw should append incremental suffix when duplicates exist', () => {
      const taken = new Set(['KW_REMOVE_POWER_METER', 'KW_REMOVE_POWER_METER_2']);
      expect(resolveUniqueKw('KW_RETRY', (k) => taken.has(k))).toEqual({
        kw: 'KW_RETRY',
        baseKw: 'KW_RETRY',
        deduplicated: false,
      });
      expect(resolveUniqueKw('KW_REMOVE_POWER_METER', (k) => taken.has(k))).toEqual({
        kw: 'KW_REMOVE_POWER_METER_3',
        baseKw: 'KW_REMOVE_POWER_METER',
        deduplicated: true,
      });
    });

    it('generateKwHelper should accurately translate common firmware & UI terms', async () => {
      const kwRetry = await generateKwHelper('proj-default', '重试');
      expect(kwRetry).toBe('KW_RETRY');

      const kwPairingSuccess = await generateKwHelper('proj-default', '配对成功');
      expect(kwPairingSuccess).toBe('KW_PAIRING_SUCCESSFUL');

      const kwConfirm = await generateKwHelper('proj-default', '确定');
      expect(kwConfirm).toBe('KW_CONFIRM');

      const kwCadence = await generateKwHelper('proj-default', '平均踏频');
      expect(kwCadence).toBe('KW_AVG_CADENCE');
    });

    it('generateKwHelper should prefer existing English text when provided', async () => {
      const kw = await generateKwHelper('proj-default', '任意自定义文字', 'Custom Feature Action');
      expect(kw).toBe('KW_CUSTOM_FEATURE_ACTION');
    });

    it('generateKwHelper should directly format pure ASCII/English source text', async () => {
      const kw = await generateKwHelper('proj-default', 'OTA Update');
      expect(kw).toBe('KW_OTA_UPDATE');
    });
  });

  describe('Single / Batch KW HTTP Endpoints', () => {
    it('POST /api/projects/:projectId/generate-kw should generate accurate KW', async () => {
      const res = await request(app)
        .post('/api/projects/proj-default/generate-kw')
        .set('Authorization', 'Bearer ' + adminToken)
        .send({ text: '重试', enText: 'Retry' });

      expect(res.status).toBe(200);
      expect(res.body.kw).toBe('KW_RETRY');
    });

    it('POST /api/projects/:projectId/batch-generate-kw should batch preview KWs', async () => {
      const res = await request(app)
        .post('/api/projects/proj-default/batch-generate-kw')
        .set('Authorization', 'Bearer ' + adminToken)
        .send({
          items: [
            { id: '1', text: '重试', enText: 'Retry' },
            { id: '2', text: '配对失败', enText: 'Pairing Failed' }
          ]
        });

      expect(res.status).toBe(200);
      expect(res.body.results.length).toBe(2);
      expect(res.body.results[0].kw).toBe('KW_RETRY');
      expect(res.body.results[1].kw).toBe('KW_PAIRING_FAILED');
    });

    it('POST /api/tables/:tableId/batch-generate-kw should update empty KWs in table', async () => {
      const res = await request(app)
        .post('/api/tables/' + testVersionId + '/batch-generate-kw')
        .set('Authorization', 'Bearer ' + adminToken)
        .send({
          overwrite: false
        });

      expect(res.status).toBe(200);
      expect(res.body.updatedCount).toBe(2);

      const recordsRes = await request(app)
        .get('/api/tables/' + testVersionId + '/records')
        .set('Authorization', 'Bearer ' + adminToken);

      expect(recordsRes.status).toBe(200);
      const t1 = recordsRes.body.records.find(r => r.fields['CN（中文）'] === '重试');
      const t2 = recordsRes.body.records.find(r => r.fields['CN（中文）'] === '配对成功');
      const t3 = recordsRes.body.records.find(r => r.fields['CN（中文）'] === '心率');

      expect(t1.fields.KW).toBe('KW_RETRY');
      expect(t2.fields.KW).toBe('KW_PAIRING_SUCCESSFUL');
      expect(t3.fields.KW).toBe('KW_EXISTING_CUSTOM');
    });

    it('POST /api/projects/:projectId/generate-kw should deduplicate against existing table KWs and respect excludeTermId', async () => {
      const dupRes = await request(app)
        .post('/api/projects/proj-default/generate-kw')
        .set('Authorization', 'Bearer ' + adminToken)
        .send({ text: '重试', enText: 'Retry', versionId: testVersionId });

      expect(dupRes.status).toBe(200);
      expect(dupRes.body.kw).toBe('KW_RETRY_2');
      expect(dupRes.body.baseKw).toBe('KW_RETRY');
      expect(dupRes.body.deduplicated).toBe(true);

      const recordsRes = await request(app)
        .get('/api/tables/' + testVersionId + '/records')
        .set('Authorization', 'Bearer ' + adminToken);
      const retryRecord = recordsRes.body.records.find(r => r.fields['CN（中文）'] === '重试');

      const selfRes = await request(app)
        .post('/api/projects/proj-default/generate-kw')
        .set('Authorization', 'Bearer ' + adminToken)
        .send({ text: '重试', enText: 'Retry', versionId: testVersionId, excludeTermId: retryRecord.id });

      expect(selfRes.status).toBe(200);
      expect(selfRes.body.kw).toBe('KW_RETRY');
      expect(selfRes.body.deduplicated).toBe(false);
    });

    it('POST /api/projects/:projectId/batch-generate-kw should deduplicate within batch and reservedKws', async () => {
      const res = await request(app)
        .post('/api/projects/proj-default/batch-generate-kw')
        .set('Authorization', 'Bearer ' + adminToken)
        .send({
          versionId: testVersionId,
          reservedKws: ['KW_REMOVE_POWER_METER'],
          items: [
            { id: 'a', text: '提示1', enText: 'Please remove the power meter before connecting' },
            { id: 'b', text: '提示2', enText: 'Remove the power meter again' }
          ]
        });

      expect(res.status).toBe(200);
      expect(res.body.results[0].kw).toBe('KW_REMOVE_POWER_METER_2');
      expect(res.body.results[0].deduplicated).toBe(true);
      expect(res.body.results[1].kw).toBe('KW_REMOVE_POWER_METER_3');
      expect(res.body.results[1].deduplicated).toBe(true);
    });

    it('POST /api/tables/:tableId/batch-generate-kw should auto-suffix duplicate generated KWs instead of skipping', async () => {
      const dedupVerId = 'ver-kw-dedup-' + Date.now();
      await db.run(
        "INSERT INTO versions (id, project_id, version_name, created_at) VALUES ($1, 'proj-default', $2, datetime('now'))",
        [dedupVerId, 'KW避重测试表_' + Date.now()]
      );
      await db.run(
        "INSERT INTO terms (id, version_id, kw, context, owner, zh_cn, translations, translations_meta, created_at, updated_at, is_locked, sort_order, status) VALUES ($1, $2, '__EMPTY_KW_D1__', '页面1', '王赵云', '请先移除功率计再连接', '{\"EN（英文）\":\"Please remove the power meter before connecting\"}', '{}', datetime('now'), datetime('now'), 0, 1, 'DRAFT')",
        ['term-dedup-1-' + Date.now(), dedupVerId]
      );
      await db.run(
        "INSERT INTO terms (id, version_id, kw, context, owner, zh_cn, translations, translations_meta, created_at, updated_at, is_locked, sort_order, status) VALUES ($1, $2, '__EMPTY_KW_D2__', '页面2', '王赵云', '请移除功率计', '{\"EN（英文）\":\"Remove the power meter now\"}', '{}', datetime('now'), datetime('now'), 0, 2, 'DRAFT')",
        ['term-dedup-2-' + Date.now(), dedupVerId]
      );

      const res = await request(app)
        .post('/api/tables/' + dedupVerId + '/batch-generate-kw')
        .set('Authorization', 'Bearer ' + adminToken)
        .send({ overwrite: false });

      expect(res.status).toBe(200);
      expect(res.body.updatedCount).toBe(2);
      expect(res.body.deduplicatedCount).toBe(1);

      const kws = res.body.modifiedTerms.map(t => t.kw).sort();
      expect(kws).toEqual(['KW_REMOVE_POWER_METER', 'KW_REMOVE_POWER_METER_2']);
    });
  });
});