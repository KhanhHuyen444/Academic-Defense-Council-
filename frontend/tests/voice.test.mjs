import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { fileURLToPath } from 'node:url';
import { recognitionConstructor, recognitionError, sessionResults } from '../src/components/voice/recognition.ts';
import { vietnameseVoice, watchVoices } from '../src/components/voice/vietnameseVoice.ts';

test('prefer vi-VN over other Vietnamese voices and the default English voice', () => {
  const preferred = { lang: 'VI_vn' };
  const voices = [{ lang: 'en-US', default: true }, { lang: 'vi' }, preferred];
  assert.equal(vietnameseVoice(voices), preferred);
  assert.equal(vietnameseVoice([{ lang: 'vi-US' }, { lang: 'vi-VN' }]).lang, 'vi-VN');
});

test('accept a Vietnamese language tag only, never an English fallback', () => {
  for (const lang of ['vi', 'vi-US', 'vi_Latn_VN']) {
    assert.equal(vietnameseVoice([{ lang: 'en' }, { lang }]).lang, lang);
  }
  assert.equal(vietnameseVoice([]), undefined);
  assert.equal(vietnameseVoice([{ lang: 'en-US', default: true }, { lang: 'vietnamese' }]), undefined);
});

test('voiceschanged updates availability after delayed loading and stops after cleanup', () => {
  const synth = new EventTarget();
  let voices = [];
  synth.getVoices = () => voices;
  const changes = [];
  const dispose = watchVoices(synth, value => changes.push(value));
  voices = [{ lang: 'vi-VN' }];
  synth.dispatchEvent(new Event('voiceschanged'));
  voices = [{ lang: 'en-US' }];
  synth.dispatchEvent(new Event('voiceschanged'));
  dispose();
  synth.dispatchEvent(new Event('voiceschanged'));
  assert.deepEqual(changes, [false, true, false]);
});

const result = (transcript, isFinal = true) => ({ 0: { transcript }, isFinal });

test('interim revisions never become a submitted segment', () => {
  const read = sessionResults();
  assert.deepEqual(read([result('xin', false)]), { text: '', preview: 'xin' });
  assert.deepEqual(read([result('xin chào', false)]), { text: '', preview: 'xin chào' });
  assert.deepEqual(read([result(' Xin chào. ')]), { text: 'Xin chào.', preview: '' });
});

test('cumulative events emit only new finals and ignore blank segments', () => {
  const read = sessionResults();
  const first = result('Một');
  assert.deepEqual(read([first, result('ha', false)]), { text: 'Một', preview: 'ha' });
  assert.equal(read([first]).text, '');
  const all = [first, result('  '), result('hai'), result('ba')];
  assert.equal(read(all).text, 'hai ba');
  assert.equal(read(all).text, '');
});

test('intentional repetitions and new sessions are independent', () => {
  const read = sessionResults();
  const word = result('vâng');
  assert.equal(read([word]).text, 'vâng');
  assert.equal(read([word, word]).text, 'vâng');
  assert.equal(sessionResults()([word]).text, 'vâng');
});

test('standard recognition takes precedence over webkit and unsupported fallback', t => {
  globalThis.window = {};
  t.after(() => { delete globalThis.window; });
  assert.equal(recognitionConstructor(), undefined);
  window.webkitSpeechRecognition = class {};
  assert.equal(recognitionConstructor(), window.webkitSpeechRecognition);
  window.SpeechRecognition = class {};
  assert.equal(recognitionConstructor(), window.SpeechRecognition);
});

test('recognition failures have actionable Vietnamese messages', () => {
  assert.match(recognitionError('not-allowed'), /quyền/);
  assert.match(recognitionError('network'), /mạng/);
  assert.match(recognitionError('no-speech'), /lời nói/);
  assert.match(recognitionError('audio-capture'), /micro/);
});

test('VoiceBar respects feature availability, empty questions and disabled', async t => {
  const server = await createServer({
    root: fileURLToPath(new URL('../', import.meta.url)),
    server: { middlewareMode: true, hmr: false },
    appType: 'custom',
  });
  t.after(async () => { delete globalThis.window; await server.close(); });
  const { VoiceBar } = await server.ssrLoadModule('/src/components/voice/VoiceBar.tsx');
  globalThis.window = {};
  const render = props => renderToStaticMarkup(createElement(VoiceBar, { onTranscriptReady: assert.fail, ...props }));
  const disabledCount = props => (render(props).match(/ disabled=""/g) ?? []).length;
  assert.match(render(), /chưa hỗ trợ nhận dạng/);
  assert.equal(disabledCount({ latestAiText: 'Câu hỏi' }), 2);
  Object.assign(window, { webkitSpeechRecognition: class {}, speechSynthesis: {}, SpeechSynthesisUtterance: class {} });
  assert.equal(disabledCount({ latestAiText: '  ' }), 1);
  assert.equal(disabledCount({ latestAiText: 'Câu hỏi' }), 0);
  assert.equal(disabledCount({ latestAiText: 'Câu hỏi', disabled: true }), 2);
});
