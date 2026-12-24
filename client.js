window.__ModuleLoader__.load({ id: 'dsh-chatgpt-plan', factory: require => {
  const React = require('react'), h = React.createElement;
  // BEGIN GENERATED LOCALE DICTIONARIES
  const dictionaries = {
    "en": {
      "panel.title": "ChatGPT plan",
      "panel.intro": "Authorize your own account for DeepSeek Harness with Sign in with ChatGPT.",
      "panel.connected": "Using ChatGPT plan · {account} · {count} models",
      "panel.disconnected": "ChatGPT plan is not connected",
      "panel.accounts": "{count} account registrations saved · Profile: {profile}",
      "panel.registration": "App registration: ",
      "panel.manager": "Manage accounts and network settings",
      "panel.signIn": "Continue with ChatGPT",
      "panel.usage": "Manage usage and limits",
      "panel.note": "After authorizing in the account manager, choose a model under “ChatGPT plan (independent authorization)” in the conversation model picker.",
      "panel.readStatus": "Could not read sign-in status.",
      "panel.openManager": "Open the account management page to view sign-in status."
    },
    "zh-CN": {
      "panel.title": "ChatGPT 套餐",
      "panel.intro": "通过 Sign in with ChatGPT 为 DeepSeek Harness 独立授权。",
      "panel.connected": "正在使用 ChatGPT 套餐 · {account} · {count} 个模型",
      "panel.disconnected": "尚未连接 ChatGPT 套餐",
      "panel.accounts": "已保存 {count} 个账号注册 · 当前配置：{profile}",
      "panel.registration": "应用注册：",
      "panel.manager": "添加 / 切换账号与网络设置",
      "panel.signIn": "Continue with ChatGPT",
      "panel.usage": "管理用量与额度",
      "panel.note": "在账号管理页完成浏览器授权后，回到会话模型菜单选择“ChatGPT 套餐（独立授权）”。",
      "panel.readStatus": "无法读取登录状态。",
      "panel.openManager": "请打开账号管理页查看登录状态。"
    }
  };
  // END GENERATED LOCALE DICTIONARIES
  const normalize = value => ['zh', 'zh-cn'].includes(String(value || '').split(',')[0].trim().split(';')[0].toLowerCase()) ? 'zh-CN' : 'en';
  function Panel({ localeService, translate }) {
    const subscribe = React.useCallback(fn => localeService.subscribe(fn), [localeService]);
    const getSnapshot = React.useCallback(() => localeService.getSnapshot(), [localeService]);
    const snapshot = React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
    const locale = normalize(snapshot.active);
    const tr = (key, params = {}) => translate(key, params);
    const config = globalThis.__DSH_CHATGPT_PLAN__;
    const [state, setState] = React.useState(null), [error, setError] = React.useState('');
    React.useEffect(() => {
      let active = true;
      const refresh = async () => { try {
        const res = await fetch(config.origin + '/api/status?lang=' + encodeURIComponent(locale), { headers: { 'X-DSH-CSRF': config.csrf } });
        if (!res.ok) throw Error(tr('panel.readStatus'));
        const data = await res.json(); if (active) { setState(data); setError(''); }
      } catch { if (active) setError(tr('panel.openManager')); } };
      refresh(); const timer = setInterval(refresh, 5000);
      return () => { active = false; clearInterval(timer); };
    }, [config?.origin, config?.csrf, locale]);
    const current = state?.profiles.find(p => p.id === state.activeProfileId);
    const linkStyle = { display: 'inline-block', padding: '9px 15px', marginRight: 12, marginTop: 12, border: '1px solid #aaa7', borderRadius: 8, textDecoration: 'none', color: 'inherit' };
    const managerHref = config?.origin ? `${config.origin}/?lang=${encodeURIComponent(locale)}` : undefined;
    return h('section', { style: { maxWidth: 700, lineHeight: 1.7 } },
      h('h2', null, tr('panel.title')),
      h('p', null, tr('panel.intro')),
      h('p', { role: 'status' }, current?.planEnabled ? tr('panel.connected', { account: current.label || current.email || (locale === 'en' ? 'Connected account' : '已连接账号'), count: current.models.length }) : tr('panel.disconnected')),
      state && h('p', null, tr('panel.accounts', { count: state.profiles.length, profile: state.profile || 'local' })),
      current && h('p', { style: { fontSize: 12, opacity: .7 } }, tr('panel.registration') + current.clientId),
      error && h('p', null, error),
      state?.notice && h('p', null, state.notice),
      h('a', { href: managerHref, target: '_blank', rel: 'noreferrer', style: linkStyle }, current?.connected ? tr('panel.manager') : tr('panel.signIn')),
      h('a', { href: 'https://chatgpt.com/settings/usage', target: '_blank', rel: 'noreferrer', style: linkStyle }, tr('panel.usage')),
      h('p', { style: { fontSize: 12, opacity: .7 } }, tr('panel.note'))
    );
  }
  return { inject: ['slots', 'locale'], apply(ctx) {
    const ns = 'dsh-chatgpt-plan';
    const disposeEn = ctx.locale.register(ns, 'en', dictionaries.en);
    const disposeZh = ctx.locale.register(ns, 'zh-CN', dictionaries['zh-CN']);
    const translate = ctx.locale.bind(ns);
    const disposeSlot = ctx.slots.inject('settings.section', () => ctx.slots.register({ name: 'settings.section', id: 'chatgpt-plan', order: 11, label: () => translate('panel.title') }, () => h(Panel, { localeService: ctx.locale, translate })));
    return () => { disposeSlot?.(); disposeZh?.(); disposeEn?.(); };
  } };
} });
