import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { equalSecret, USAGE_URL } from './oauth.mjs';
import { getMessages, normalizeLocale, translate as t } from './i18n.mjs';

const escape = text => String(text).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const jsonForScript = value => JSON.stringify(value).replaceAll('<', '\\u003c');
const pageKeys = ['ui.pageIntro','ui.cancelLogin','ui.manageUsage','ui.networkTitle','ui.networkOnly','ui.proxySystem','ui.proxyDirect','ui.proxyCustom','ui.proxyAddress','ui.saveNetwork','ui.localNotice','ui.pendingProfile','ui.currentAccount','ui.planInUse','ui.connectedNoPlan','ui.signedOut','ui.editLabel','ui.labelPrompt','ui.switchAccount','ui.signInAgain','ui.authorizePlan','ui.refreshModels','ui.signOut','ui.addAccount','ui.failed'];

export function managementHtml(config, message = '') {
  const locale = normalizeLocale(config.locale), lang = locale === 'zh-CN' ? 'zh-CN' : 'en';
  const words = Object.fromEntries(pageKeys.map(key => [key, t(locale, key)]));
  const copy = { words, continueWithChatGPT: 'Continue with ChatGPT', pageTitle: 'DeepSeek Harness · ' + t(locale, 'provider.name') };
  return `<!doctype html><html lang="${lang}"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escape(copy.pageTitle)}</title>
<style>body{font:15px/1.65 -apple-system,BlinkMacSystemFont,sans-serif;color:#222;background:#f5f6f8;margin:0;padding:48px 24px}main{max-width:740px;margin:auto;background:white;border:1px solid #e4e7eb;border-radius:20px;padding:32px}h1{font-size:25px;margin:0 0 8px}p{color:#555}button,a{font:inherit}button{border:1px solid #ccd1d9;border-radius:8px;padding:9px 14px;margin:5px;background:white;cursor:pointer}button.primary{background:#111;color:white;border-color:#111}button:disabled{opacity:.5}article{border:1px solid #dde2e9;border-radius:12px;padding:16px;margin:14px 0}small{color:#667;display:block}#message{white-space:pre-wrap;color:#305c45}a{color:#235cb5}footer{margin-top:24px;color:#777;font-size:12px}</style>
<main><h1>${escape(copy.pageTitle)}</h1><p>${escape(t(locale, 'ui.pageIntro'))}</p><p id="message" role="status">${escape(message)}</p><div id="accounts"></div><button class="primary" id="connect">${copy.continueWithChatGPT}</button><button id="cancel">${escape(t(locale, 'ui.cancelLogin'))}</button><p><a href="${USAGE_URL}" target="_blank" rel="noreferrer">${escape(t(locale, 'ui.manageUsage'))}</a></p><section id="network" hidden><h2>${escape(t(locale, 'ui.networkTitle'))}</h2><p>${escape(t(locale, 'ui.networkOnly'))}</p><select id="network-mode"><option value="system">${escape(t(locale, 'ui.proxySystem'))}</option><option value="direct">${escape(t(locale, 'ui.proxyDirect'))}</option><option value="proxy">${escape(t(locale, 'ui.proxyCustom'))}</option></select><input id="proxy-url" type="url" placeholder="http://127.0.0.1:7890" aria-label="${escape(t(locale, 'ui.proxyAddress'))}"><button id="save-network">${escape(t(locale, 'ui.saveNetwork'))}</button></section><footer>${escape(t(locale, 'ui.localNotice'))}</footer></main>
<script nonce="${config.nonce}">
const config=${jsonForScript({ csrf: config.csrf, locale, text: copy })};
const t=(key,params={})=>(config.text.words[key]||key).replace(/\\{([a-zA-Z0-9_]+)\\}/g,(_,name)=>String(params[name]??''));
let networkInitialized=false;
async function api(path,data){const r=await fetch(path,{method:data?'POST':'GET',headers:{'X-DSH-CSRF':config.csrf,'Accept-Language':config.locale,...(data?{'Content-Type':'application/json'}:{})},...(data?{body:JSON.stringify(data)}:{})});const j=await r.json();if(!r.ok)throw Error(j.error||t('ui.failed'));return j;}
function button(label,run){const b=document.createElement('button');b.textContent=label;b.onclick=async()=>{b.disabled=true;try{await run();await refresh();}catch(e){document.querySelector('#message').textContent=e.message;}finally{b.disabled=false;}};return b;}
function login(id,enablePlan=false){const f=document.createElement('form');f.method='POST';f.action='/oauth/start';for(const [name,value] of Object.entries({csrf:config.csrf,profileId:id||'',newProfile:id?'false':'true',enablePlan:String(enablePlan),locale:config.locale})){const i=document.createElement('input');i.type='hidden';i.name=name;i.value=value;f.append(i);}document.body.append(f);f.submit();}
async function refresh(){const s=await api('/api/status?lang='+encodeURIComponent(config.locale));if(s.network&&!networkInitialized){networkInitialized=true;document.querySelector('#network').hidden=false;document.querySelector('#network-mode').value=s.network.mode;document.querySelector('#proxy-url').value=s.network.proxyUrl||'';networkInputs();}const area=document.querySelector('#accounts');area.replaceChildren();if(s.notice)document.querySelector('#message').textContent=s.notice;for(const p of s.profiles){const a=document.createElement('article');const title=document.createElement('strong');title.textContent=(p.label?p.label+' · ':'')+(p.email||t('ui.pendingProfile'))+(p.id===s.activeProfileId?' · '+t('ui.currentAccount'):'');const detail=document.createElement('small');detail.textContent=p.clientId+' · '+(p.planEnabled?t('ui.planInUse',{count:p.models.length}):p.connected?t('ui.connectedNoPlan'):t('ui.signedOut'));a.append(title,detail);if(p.refreshWarning){const warning=document.createElement('small');warning.textContent=p.refreshWarning;a.append(warning);}a.append(button(t('ui.editLabel'),async()=>{const label=prompt(t('ui.labelPrompt'),p.label||'');if(label!==null)await api('/api/rename',{id:p.id,label});}));if(p.id!==s.activeProfileId)a.append(button(t('ui.switchAccount'),()=>api('/api/select',{id:p.id})));a.append(button(p.connected?t('ui.signInAgain'):config.text.continueWithChatGPT,()=>login(p.id)));if(p.connected&&!p.planEnabled)a.append(button(t('ui.authorizePlan'),()=>login(p.id,true)));if(p.planEnabled&&p.id===s.activeProfileId)a.append(button(t('ui.refreshModels'),()=>api('/api/models',{})));if(p.connected)a.append(button(t('ui.signOut'),()=>api('/api/signout',{id:p.id})));area.append(a);}document.querySelector('#cancel').hidden=!s.pending;document.querySelector('#connect').textContent=s.profiles.length?t('ui.addAccount'):config.text.continueWithChatGPT;}
function networkInputs(){document.querySelector('#proxy-url').disabled=document.querySelector('#network-mode').value!=='proxy';}
document.querySelector('#network-mode').onchange=networkInputs;document.querySelector('#save-network').onclick=async()=>{try{await api('/api/network',{mode:document.querySelector('#network-mode').value,proxyUrl:document.querySelector('#proxy-url').value});await refresh();}catch(e){document.querySelector('#message').textContent=e.message;}};
document.querySelector('#connect').onclick=()=>login();document.querySelector('#cancel').onclick=async()=>{await api('/api/cancel',{});await refresh();};refresh().catch(e=>document.querySelector('#message').textContent=e.message);
</script></html>`;
}

export async function startManagement(auth, { port = 18762, network, profile = 'local' } = {}) {
  await auth.initialize();
  const csrf = randomBytes(32).toString('base64url'), nonce = randomBytes(24).toString('base64url');
  let origin;
  const status = async locale => ({ ...await auth.status(locale), network: network?.status(), profile });
  const server = createServer(async (req, res) => {
    const security = { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY',
      'content-security-policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'self' https://auth.openai.com; frame-ancestors 'none'; base-uri 'none'` };
    const allowedOrigin = req.headers.origin === origin || req.headers.origin === 'dsh-app://app';
    if (allowedOrigin) Object.assign(security, { 'access-control-allow-origin': req.headers.origin, 'access-control-allow-headers': 'Content-Type, X-DSH-CSRF', 'access-control-allow-methods': 'GET, POST, OPTIONS', vary: 'Origin' });
    const send = (statusCode, body, type = 'application/json') => { res.writeHead(statusCode, { ...security, 'content-type': `${type}; charset=utf-8` }); res.end(type === 'application/json' ? JSON.stringify(body) : body); };
    try {
      const url = new URL(req.url, origin);
      let locale = normalizeLocale(url.searchParams.get('lang') || req.headers['accept-language']);
      if (req.headers.host !== new URL(origin).host) return send(403, { error: t(locale, 'error.invalidHost') });
      if (req.method === 'OPTIONS') return allowedOrigin ? send(204, '') : send(403, { error: t(locale, 'error.invalidOrigin') });
      if (req.method === 'GET' && url.pathname === '/') {
        security['referrer-policy'] = 'same-origin';
        return send(200, managementHtml({ csrf, nonce, locale }), 'text/html');
      }
      if (req.method === 'GET' && url.pathname === '/auth/callback') {
        const callbackLocale = normalizeLocale(auth.pending?.locale || locale);
        try { await auth.callback(url, callbackLocale); }
        catch (error) { auth.setRawNotice(error.message, callbackLocale); }
        res.writeHead(303, { ...security, location: `/?lang=${encodeURIComponent(callbackLocale)}` }); return res.end();
      }
      let data;
      if (req.method === 'POST') {
        if (!allowedOrigin) return send(403, { error: t(locale, 'error.invalidOrigin') });
        let body = '';
        for await (const part of req) { body += part; if (body.length > 8192) return send(413, { error: t(locale, 'error.requestTooLarge') }); }
        data = req.headers['content-type']?.startsWith('application/x-www-form-urlencoded') ? Object.fromEntries(new URLSearchParams(body)) : JSON.parse(body || '{}');
        if (data.locale) locale = normalizeLocale(data.locale);
      }
      auth.setLocale(locale);
      if (!equalSecret(req.headers['x-dsh-csrf'] || data?.csrf, csrf)) return send(403, { error: t(locale, 'error.invalidCsrf') });
      if (req.method === 'GET' && url.pathname === '/api/status') return send(200, await status(locale));
      if (req.method !== 'POST') return send(404, { error: t(locale, 'error.notFound') });
      if (url.pathname === '/oauth/start') {
        const location = await auth.begin({ redirectUri: `${origin}/auth/callback`, profileId: data.profileId || undefined, newProfile: data.newProfile === 'true', enablePlan: data.enablePlan === 'true', locale });
        res.writeHead(303, { ...security, location }); return res.end();
      }
      if (url.pathname === '/api/select') await auth.select(data.id, locale);
      else if (url.pathname === '/api/rename') await auth.rename(data.id, data.label, locale);
      else if (url.pathname === '/api/network') { if (!network) throw new Error(t(locale, 'error.networkUnavailable')); await network.configure(data, locale); auth.changed(); auth.setNotice('notice.networkSaved', {}, locale); }
      else if (url.pathname === '/api/signout') await auth.signOut(data.id, locale);
      else if (url.pathname === '/api/cancel') auth.cancel();
      else if (url.pathname === '/api/models') await auth.refreshModels();
      else return send(404, { error: t(locale, 'error.notFound') });
      return send(200, await status(locale));
    } catch (error) { send(400, { error: error instanceof SyntaxError ? t(locale, 'error.invalidRequest') : error.message }); }
  });
  const listen = value => new Promise((resolve, reject) => {
    const fail = error => { server.removeListener('listening', ready); reject(error); };
    const ready = () => { server.removeListener('error', fail); resolve(); };
    server.once('error', fail); server.once('listening', ready); server.listen(value, '127.0.0.1');
  });
  try { await listen(port); } catch (error) { if (error.code !== 'EADDRINUSE' || port === 0) throw error; await listen(0); }
  origin = `http://127.0.0.1:${server.address().port}`;
  return { origin, csrf, close: () => { auth.cancel(); auth.requestController.abort(); server.close(); server.closeAllConnections(); } };
}
