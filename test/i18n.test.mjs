import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { getClientMessages, getMessages, normalizeLocale, translate } from '../i18n.mjs';
import { managementHtml } from '../management.mjs';
import { validateNetwork } from '../network.mjs';
import { planPayload } from '../adapter.mjs';

test('locale normalization supports English and Simplified Chinese, and falls back to English', () => {
  assert.equal(normalizeLocale('en'), 'en');
  assert.equal(normalizeLocale('en-US,en;q=0.9'), 'en');
  assert.equal(normalizeLocale('zh-CN'), 'zh-CN');
  assert.equal(normalizeLocale('zh-CN,zh;q=0.9,en;q=0.8'), 'zh-CN');
  assert.equal(normalizeLocale('zh'), 'zh-CN');
  assert.equal(normalizeLocale('zh-TW'), 'en');
  assert.equal(normalizeLocale('fr-FR'), 'en');
});

test('English and Chinese dictionaries have matching keys and interpolation placeholders', () => {
  const en = getMessages('en'), zh = getMessages('zh-CN');
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort());
  const placeholders = value => [...value.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map(match => match[1]).sort();
  for (const key of Object.keys(en)) assert.deepEqual(placeholders(zh[key]), placeholders(en[key]), `placeholder mismatch for ${key}`);
  assert.equal(translate('fr-FR', 'error.modelsRequest', { status: 401 }), 'The OpenAI model-list request failed (401).');
  assert.equal(translate('zh-CN', 'error.modelsRequest', { status: 401 }), 'OpenAI 模型列表请求失败（401）。');
  assert.equal(translate('en', 'ui.panel.connected', { account: 'Personal', count: 2 }), 'Using ChatGPT plan · Personal · 2 models');
});

test('Client locale registration provides the same bilingual key set', async () => {
  const source = await readFile(new URL('../client.js', import.meta.url), 'utf8');
  assert.match(source, /\/api\/status\?lang=/);
  assert.doesNotMatch(source, /Accept-Language/);
  let moduleDefinition, slotFactory, slotOptions, active = 'en';
  runInNewContext(source, {
    window: { __ModuleLoader__: { load: value => { moduleDefinition = value; } } },
    globalThis: { __DSH_CHATGPT_PLAN__: { origin: 'http://127.0.0.1:18762', csrf: 'test' } },
  });
  const registered = {};
  const react = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useCallback: fn => fn,
    useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
    useState: initial => [initial, () => {}],
    useEffect: () => {},
  };
  const plugin = moduleDefinition.factory(name => name === 'react' ? react : undefined);
  plugin.apply({
    locale: {
      register: (_namespace, locale, dict) => { registered[locale] = dict; return () => {}; },
      bind: () => (key, params = {}) => (registered[active]?.[key] || registered.en[key] || key).replace(/\{([a-z]+)\}/g, (_, key) => String(params[key] ?? '')),
      getLocale: () => ({ active }), getSnapshot: () => ({ active }), subscribe: () => () => {},
    },
    slots: { inject: (_key, register) => { register(); return () => {}; }, register: (options, component) => { slotOptions = options; slotFactory = component; return () => {}; } },
  });
  assert.deepEqual(Object.keys(registered['zh-CN']).sort(), Object.keys(registered.en).sort());
  assert.equal(JSON.stringify(registered.en), JSON.stringify(getClientMessages('en')));
  assert.equal(JSON.stringify(registered['zh-CN']), JSON.stringify(getClientMessages('zh-CN')));
  assert.equal(registered.en['panel.title'], 'ChatGPT plan');
  assert.equal(registered['zh-CN']['panel.title'], 'ChatGPT 套餐');
  assert.equal(slotOptions.label(), 'ChatGPT plan');
  const renderText = node => typeof node === 'string' ? node : node?.children?.map(renderText).join('') || '';
  const renderPanel = () => { const element = slotFactory(); return renderText(element.type(element.props)); };
  active = 'en';
  const english = renderPanel();
  assert.match(english, /ChatGPT plan is not connected/);
  assert.doesNotMatch(english, /\p{Script=Han}/u);
  active = 'zh-CN';
  assert.equal(slotOptions.label(), 'ChatGPT 套餐');
  const chinese = renderPanel();
  assert.match(chinese, /尚未连接 ChatGPT 套餐/);
});

test('management page uses the selected locale and safely escapes initial notices', () => {
  const en = managementHtml({ csrf: 'test', nonce: 'test', locale: 'en' }, '<unsafe>');
  const zh = managementHtml({ csrf: 'test', nonce: 'test', locale: 'zh-CN' });
  const unknown = managementHtml({ csrf: 'test', nonce: 'test', locale: 'fr-FR' });
  assert.match(en, /<html lang="en">/);
  assert.match(en, /ChatGPT plan \(independent authorization\)/);
  assert.match(en, /&lt;unsafe&gt;/);
  assert.match(zh, /<html lang="zh-CN">/);
  assert.match(zh, /取消等待中的登录/);
  assert.match(unknown, /<html lang="en">/);
  assert.match(unknown, /Cancel pending sign-in/);
});

test('network and request-adapter validation errors are localized without changing validation', () => {
  assert.throws(() => validateNetwork({ mode: 'bad' }, 'en'), /Network mode must/);
  assert.throws(() => validateNetwork({ mode: 'bad' }, 'zh-CN'), /网络模式必须/);
  assert.throws(() => validateNetwork({ mode: 'proxy', proxyUrl: 'socks5://127.0.0.1:99' }, 'en'), /Only an HTTP\(S\) host/);
  assert.throws(() => validateNetwork({ mode: 'proxy', proxyUrl: 'socks5://127.0.0.1:99' }, 'zh-CN'), /代理地址仅支持/);
  assert.throws(() => planPayload({}, 'en'), /complete message array/);
  assert.throws(() => planPayload({}, 'zh-CN'), /完整消息数组/);
});
