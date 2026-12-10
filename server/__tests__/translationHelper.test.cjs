const {
  resolveGlossaryTranslations,
  buildMatchedGlossaryTerms,
  parseDifyWorkflowOutputs,
  isKnownLanguageKey,
  createEscapedSequenceProtector,
} = require('../utils/translationHelper.cjs');

describe('server/utils/translationHelper', () => {
  const legacyGlossaryClose = {
    cn_term: '关闭',
    en_term: 'close',
    fields: JSON.stringify({
      所在页面: '赛段结算弹窗',
      KW: 'KW_RIDE_RACE_STAGE_COMPLETED_CLOSE',
      'CN（中文）': '关闭',
      'EN（英文）': 'close',
      'FR（法）': 'fermer',
      'DE（德）': 'schließen',
      '荷兰': 'sluiten',
    }),
  };

  it('does NOT mark glossary match as complete when requested Thai is missing (fixes 0-success/2-failed)', () => {
    const resolved = resolveGlossaryTranslations(
      legacyGlossaryClose,
      ['泰语'],
      {
        preserve_existing: true,
        existing_translations: { 'EN（英文）': 'off', 'FR（法）': 'Arrêt' },
      }
    );

    expect(resolved.isComplete).toBe(false);
    expect(resolved.missingFromGlossary).toEqual(['泰语']);
    expect(resolved.tmTranslations).toEqual({});
    expect(resolved.glossarySource['EN（英文）']).toBe('close');
    expect(resolved.glossarySource['荷兰']).toBe('sluiten');
  });

  it('splits partial glossary hit (EN present, Thai missing) so AI only translates missing Thai', () => {
    const resolved = resolveGlossaryTranslations(
      legacyGlossaryClose,
      ['EN（英文）', '泰语'],
      {}
    );

    expect(resolved.isComplete).toBe(false);
    expect(resolved.tmTranslations).toEqual({ 'EN（英文）': 'close' });
    expect(resolved.missingFromGlossary).toEqual(['泰语']);
  });

  it('marks glossary match as complete when all requested languages exist in glossary', () => {
    const resolved = resolveGlossaryTranslations(
      { cn_term: '踏频传感器', en_term: 'Cadence Sensor', fields: '{"所在页面":"主界面"}' },
      ['EN（英文）'],
      {}
    );

    expect(resolved.isComplete).toBe(true);
    expect(resolved.tmTranslations).toEqual({ 'EN（英文）': 'Cadence Sensor' });
    expect(resolved.missingFromGlossary).toEqual([]);
  });

  it('injects partial glossary translations alongside existing_translations into Dify context', () => {
    const terms = buildMatchedGlossaryTerms(
      [legacyGlossaryClose],
      '关闭',
      legacyGlossaryClose,
      { 'EN（英文）': 'off' },
      { 'EN（英文）': 'close', 'FR（法）': 'fermer' }
    );

    expect(terms).toHaveLength(2);
    expect(terms[0]['各语种强制翻译']).toEqual({ 'EN（英文）': 'off' });
    expect(terms[1]['各语种强制翻译']).toEqual({ 'EN（英文）': 'close', 'FR（法）': 'fermer' });
  });

  it('parses flat Thai/TH/Swedish outputs without failing wrapper checks', () => {
    expect(isKnownLanguageKey('text', ['泰语'])).toBe(false);
    expect(isKnownLanguageKey('泰语', ['泰语'])).toBe(true);
    expect(isKnownLanguageKey('TH', ['泰语'])).toBe(true);

    const flatThai = parseDifyWorkflowOutputs({ data: { outputs: { 泰语: 'ปิด' } } }, ['泰语']);
    expect(flatThai).toEqual({ ok: true, resultObj: { 泰语: 'ปิด' } });

    const wrappedThai = parseDifyWorkflowOutputs(
      { data: { outputs: { text: '```json\n{"TH": "ปิด"}\n```' } } },
      ['泰语']
    );
    expect(wrappedThai).toEqual({ ok: true, resultObj: { TH: 'ปิด' } });
  });

  it('recognizes Finnish and Turkish across Chinese names, ISO codes, English names, and Turkish diacritics', () => {
    const resolved = resolveGlossaryTranslations(
      legacyGlossaryClose,
      ['EN（英文）', '芬兰语', '土耳其语'],
      {}
    );
    expect(resolved.isComplete).toBe(false);
    expect(resolved.tmTranslations).toEqual({ 'EN（英文）': 'close' });
    expect(resolved.missingFromGlossary).toEqual(['芬兰语', '土耳其语']);

    expect(isKnownLanguageKey('芬兰语', ['芬兰语'])).toBe(true);
    expect(isKnownLanguageKey('土耳其语', ['土耳其语'])).toBe(true);
    expect(isKnownLanguageKey('FI')).toBe(true);
    expect(isKnownLanguageKey('FIN')).toBe(true);
    expect(isKnownLanguageKey('Finnish')).toBe(true);
    expect(isKnownLanguageKey('TR')).toBe(true);
    expect(isKnownLanguageKey('TUR')).toBe(true);
    expect(isKnownLanguageKey('Turkish')).toBe(true);
    expect(isKnownLanguageKey('Türkçe')).toBe(true);

    const flatFiTr = parseDifyWorkflowOutputs(
      { data: { outputs: { FI: 'Sulje', TR: 'Kapat' } } },
      ['芬兰语', '土耳其语']
    );
    expect(flatFiTr).toEqual({ ok: true, resultObj: { FI: 'Sulje', TR: 'Kapat' } });

    const wrappedFiTr = parseDifyWorkflowOutputs(
      { data: { outputs: { text: '```json\n{"Finnish": "Sulje", "Türkçe": "Kapat"}\n```' } } },
      ['芬兰语', '土耳其语']
    );
    expect(wrappedFiTr).toEqual({ ok: true, resultObj: { Finnish: 'Sulje', 'Türkçe': 'Kapat' } });
  });

  it('returns HTTP 500 error (never 200) when Dify code node returns an error object without fallback JSON', () => {
    const parsed = parseDifyWorkflowOutputs(
      { data: { outputs: { result: JSON.stringify({ error: 'LLM quota exceeded' }) } } },
      ['泰语']
    );
    expect(parsed.ok).toBe(false);
    expect(parsed.status).toBe(500);
    expect(parsed.error).toContain('LLM quota exceeded');
  });

  it('protects \\\\n and \\n across inputs/glossary/existing_translations and restores them verbatim after JSON.parse', () => {
    const src = '蜂鸣器 – 短鸣开始重置，长鸣确认完成 \\\\n 3.如果设备曾与当前手机配对';
    const single = '第一行\\n第二行';
    const realNewline = 'Line 1\nLine 2';

    const protector = createEscapedSequenceProtector([src, single, realNewline]);
    const protectedSrc = protector.protectText(src);
    const protectedSingle = protector.protectText(single);
    const protectedReal = protector.protectText(realNewline);

    expect(protectedSrc).toBe('蜂鸣器 – 短鸣开始重置，长鸣确认完成 [[GH_ESC_0]] 3.如果设备曾与当前手机配对');
    expect(protectedSingle).toBe('第一行[[GH_ESC_1]]第二行');
    expect(protectedReal).toBe('Line 1\nLine 2');
    expect(protector.hasPlaceholders()).toBe(true);

    // Simulate LLM echoing the placeholder (even with accidental inner whitespace) inside JSON
    const parsedOut = parseDifyWorkflowOutputs({
      data: {
        outputs: {
          text: JSON.stringify({
            'EN（英文）': 'Buzzer – short beep [[GH_ESC_0]] 3. If previously paired',
            'FR（法）': 'Buzzer – bip court [[ GH_ESC_0 ]] 3. Si déjà jumelé',
            'DE（德）': 'Zeile 1[[GH_ESC_1]]Zeile 2',
          }),
        },
      },
    });
    expect(parsedOut.ok).toBe(true);

    const restored = protector.restoreValue(parsedOut.resultObj);
    expect(restored['EN（英文）']).toBe('Buzzer – short beep \\\\n 3. If previously paired');
    expect(restored['FR（法）']).toBe('Buzzer – bip court \\\\n 3. Si déjà jumelé');
    expect(restored['DE（德）']).toBe('Zeile 1\\nZeile 2');
  });

  it('avoids placeholder prefix collisions when source text already contains [[GH_ESC_', () => {
    const tricky = 'Keep [[GH_ESC_0]] and \\\\n intact';
    const protector = createEscapedSequenceProtector([tricky]);
    const protectedText = protector.protectText(tricky);

    expect(protectedText).toContain('[[GH_ESC_0]]');
    expect(protectedText).toContain('[[GH_ESC_1_0]]');
    expect(protector.restoreText(protectedText)).toBe(tricky);
  });
});
