import { randomBytes, createHash, createPublicKey, verify, timingSafeEqual } from 'node:crypto';
import { Store } from './storage.mjs';
import { normalizeLocale, translate as t } from './i18n.mjs';
export const ISSUER = 'https://auth.openai.com';
export const RESOURCE = 'https://api.openai.com/v1';
export const AUTHORIZE = `${ISSUER}/api/accounts/authorize`;
export const TOKEN = `${ISSUER}/api/accounts/oauth/token`;
export const PLAN_SCOPE = 'chatgpt.tokens.use.direct';
export const SCOPES = `openid profile email offline_access resource.invoke ${PLAN_SCOPE}`;
export const USAGE_URL = 'https://chatgpt.com/settings/usage';
const random = () => randomBytes(32).toString('base64url');
export const equalSecret = (a, b) => typeof a === 'string' && typeof b === 'string' && Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const field = (value, label, locale = 'en') => { if (typeof value !== 'string' || !value.trim()) throw new Error(t(locale, 'error.inputMissing', { field: label })); return value; };
const terminalRefresh = new Set(['invalid_grant', 'invalid_refresh_token', 'token_expired', 'refresh_token_expired', 'refresh_token_invalidated', 'refresh_token_reused']);
const clearTokens = profile => { for (const key of ['access_token', 'refresh_token', 'id_token', 'expiresAt', 'earliestRefreshAt', 'scopes']) delete profile[key]; profile.models = []; };

export function validateIdToken(jwt, { jwks, clientId, nonce, now = Date.now(), locale = 'en' }) {
  try {
    const parts = jwt.split('.');
    if (parts.length !== 3) throw new Error();
    const header = JSON.parse(Buffer.from(parts[0], 'base64url'));
    const claims = JSON.parse(Buffer.from(parts[1], 'base64url'));
    if (!['RS256', 'ES256'].includes(header.alg) || typeof header.kid !== 'string') throw new Error();
    const matches = jwks.keys.filter(key => key.kid === header.kid && (!key.alg || key.alg === header.alg) && (!key.use || key.use === 'sig'));
    if (matches.length !== 1 || matches[0].kty !== (header.alg === 'RS256' ? 'RSA' : 'EC')) throw new Error();
    const key = createPublicKey({ key: matches[0], format: 'jwk' });
    const options = header.alg === 'ES256' ? { key, dsaEncoding: 'ieee-p1363' } : key;
    if (!verify('sha256', Buffer.from(`${parts[0]}.${parts[1]}`), options, Buffer.from(parts[2], 'base64url'))) throw new Error();
    const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (claims.iss !== ISSUER || !audiences.includes(clientId) || (audiences.length > 1 && claims.azp !== clientId) || (claims.azp && claims.azp !== clientId)) throw new Error();
    if (typeof claims.sub !== 'string' || !claims.sub || !Number.isFinite(claims.exp) || claims.exp * 1000 <= now) throw new Error();
    if (Number.isFinite(claims.nbf) && claims.nbf * 1000 > now + 60000) throw new Error();
    if (nonce !== undefined && !equalSecret(claims.nonce, nonce)) throw new Error();
    return { issuer: claims.iss, subject: claims.sub, email: typeof claims.email === 'string' ? claims.email : undefined };
  } catch { const error = new Error(t(locale, 'error.identity')); error.integrity = true; throw error; }
}

export class ChatGPTAuth {
  constructor({ store = new Store(), fetcher = fetch, now = Date.now, onChange = () => {} } = {}) {
    this.store = store; this.fetcher = fetcher; this.now = now; this.onChange = onChange; this.pending = null;
    this.requestController = new AbortController(); this.notice = ''; this.noticeKey = ''; this.noticeParams = {}; this.noticeLocale = 'en'; this.locale = 'en'; this.generation = 0; this.loginRevision = 0;
    this.refreshes = new Map(); this.refreshFailures = new Map(); this.preemptMs = 300000;
  }
  changed() { this.requestController.abort(); this.requestController = new AbortController(); this.generation++; this.onChange(); }
  setLocale(locale) {
    const next = normalizeLocale(locale), changed = next !== this.locale;
    this.locale = next;
    if (changed) this.onChange();
  }
  setNotice(key, params = {}, locale = this.locale) {
    const selected = normalizeLocale(locale);
    this.noticeKey = key; this.noticeParams = params; this.noticeLocale = selected;
    this.notice = t(selected, key, params);
  }
  setRawNotice(message, locale = this.locale) {
    this.notice = String(message || ''); this.noticeKey = ''; this.noticeParams = {};
    this.noticeLocale = normalizeLocale(locale);
  }
  async request(url, options = {}, locale = this.locale) {
    try { return await this.fetcher(url, { ...options, redirect: 'error', signal: options.signal || AbortSignal.timeout(25000) }); }
    catch (error) {
      if (options.signal?.aborted || (url instanceof Request && url.signal.aborted)) throw error;
      throw new Error(t(locale, 'error.openaiNetwork'));
    }
  }
  async metadata(locale = this.locale) {
    if (!this.discovery) {
      const res = await this.request(`${ISSUER}/.well-known/openid-configuration`, {}, locale);
      if (!res.ok) throw new Error(t(locale, 'error.discovery'));
      const data = await res.json();
      if (data.issuer !== ISSUER || new URL(data.jwks_uri).origin !== ISSUER || new URL(data.revocation_endpoint).origin !== ISSUER) throw new Error(t(locale, 'error.discoveryOrigin'));
      this.discovery = data;
    }
    return this.discovery;
  }
  async identity(token, clientId, nonce, locale = this.locale) {
    const meta = await this.metadata(locale);
    const res = await this.request(meta.jwks_uri, {}, locale);
    if (!res.ok) throw new Error(t(locale, 'error.jwks'));
    return validateIdToken(field(token, 'id_token', locale), { jwks: await res.json(), clientId, nonce, now: this.now(), locale });
  }
  async tokenRequest(params, locale = this.locale) {
    const res = await this.request(TOKEN, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params) }, locale);
    let data; try { data = await res.json(); } catch { throw new Error(t(locale, 'error.invalidResponse', { status: res.status })); }
    if (!res.ok) {
      const rawCode = typeof data.error === 'string' ? data.error : data.error?.code;
      const code = typeof rawCode === 'string' && /^[a-z_]{1,80}$/.test(rawCode) ? rawCode : 'oauth_request_failed';
      const error = new Error(t(locale, 'error.oauthFailed', { status: res.status, code })); error.code = code; throw error;
    }
    return data;
  }
  credentials(token, previous, locale = this.locale) {
    const expires = token.expires_in;
    const scopes = typeof token.scope === 'string' ? token.scope.split(/\s+/).filter(Boolean) : previous?.scopes;
    if (!Array.isArray(scopes)) throw new Error(t(locale, 'error.scopesMissing'));
    // Identity-only consent is still a valid sign-in, but must never enable inference.
    if (!scopes.includes(PLAN_SCOPE)) return {
      scopes, id_token: token.id_token || previous?.id_token,
      ...(typeof token.access_token === 'string' ? { access_token: token.access_token } : {}),
      ...(typeof token.refresh_token === 'string' ? { refresh_token: token.refresh_token } : {}),
      expiresAt: Number.isFinite(expires) && expires > 0 ? this.now() + expires * 1000 : 0,
    };
    if (!Number.isFinite(expires) || expires <= 0 || token.token_type?.toLowerCase() !== 'bearer') throw new Error(t(locale, 'error.tokenInvalid'));
    const earliest = typeof token.earliest_refresh_at === 'number' ? token.earliest_refresh_at * 1000 : Date.parse(token.earliest_refresh_at);
    return { access_token: field(token.access_token, 'access_token', locale), refresh_token: field(token.refresh_token, 'refresh_token', locale), id_token: token.id_token || previous?.id_token,
      expiresAt: this.now() + expires * 1000, earliestRefreshAt: Number.isFinite(earliest) ? earliest : 0, scopes, token_type: 'Bearer' };
  }
  async initialize() { await this.store.transact(() => {}); }
  async status(locale = this.locale) {
    this.setLocale(locale);
    const data = await this.store.load(locale);
    const requestedLocale = normalizeLocale(locale);
    const notice = this.noticeKey
      ? t(requestedLocale, this.noticeKey, this.noticeParams)
      : this.noticeLocale === requestedLocale ? this.notice : '';
    return { activeProfileId: data.activeProfileId, pending: !!this.pending && this.pending.expiresAt > this.now(), notice,
      profiles: data.profiles.map(p => ({ id: p.id, clientId: p.clientId, label: p.label || '', email: p.email, connected: !!(p.id_token || p.access_token), planEnabled: !!p.access_token && !!p.scopes?.includes(PLAN_SCOPE), models: (p.models || []).map(m => ({ slug: m.slug, display_name: m.display_name })), expiresAt: p.expiresAt,
        refreshWarning: this.refreshFailures.has(`${p.id}:${locale}`) ? (p.expiresAt > this.now() ? t(locale, 'notice.refreshValid') : t(locale, 'notice.refreshExpired')) : '' })) };
  }
  async begin({ redirectUri, profileId, newProfile = false, enablePlan = false, locale = this.locale } = {}) {
    locale = normalizeLocale(locale); this.setLocale(locale);
    const redirect = new URL(redirectUri);
    if (redirect.protocol !== 'http:' || redirect.hostname !== '127.0.0.1' || redirect.pathname !== '/auth/callback') throw new Error(t(locale, 'error.callbackHost'));
    if (this.pending && this.pending.expiresAt > this.now()) throw new Error(t(locale, 'error.loginPending'));
    const data = await this.store.load(locale);
    const profile = newProfile ? null : data.profiles.find(p => p.id === (profileId || data.activeProfileId));
    if (profileId && !profile) throw new Error(t(locale, 'error.profileMissing'));
    const attempt = { state: random(), nonce: random(), verifier: random(), redirectUri, profileId: profile?.id, clientId: profile?.clientId,
      hostId: data.hostId, expiresAt: this.now() + 10 * 60000, revision: ++this.loginRevision, locale };
    const params = new URLSearchParams({ client_id: profile?.clientId || 'dynamic_agent_client', ext_agent_host_id: data.hostId, response_type: 'code', redirect_uri: redirectUri,
      resource: RESOURCE, scope: SCOPES, state: attempt.state, nonce: attempt.nonce, code_challenge_method: 'S256', code_challenge: createHash('sha256').update(attempt.verifier).digest('base64url') });
    if (!profile) params.set('agent_name_hint', 'DeepSeek Harness');
    if (profile?.id_token) params.set('id_token_hint', profile.id_token);
    if (profile?.email) params.set('login_hint', profile.email);
    if (enablePlan && profile) params.set('prompt', 'consent');
    this.pending = attempt; this.notice = ''; this.noticeKey = ''; this.noticeLocale = locale;
    return `${AUTHORIZE}?${params}`;
  }
  cancel() { this.pending = null; this.loginRevision++; }
  async callback(url, locale = this.locale) {
    const attempt = this.pending;
    locale = normalizeLocale(attempt?.locale || locale); this.setLocale(locale);
    if (!attempt || attempt.expiresAt <= this.now() || url.searchParams.getAll('state').length !== 1 || !equalSecret(url.searchParams.get('state'), attempt.state)) throw new Error(t(locale, 'error.state'));
    this.pending = null;
    if (url.searchParams.has('error')) throw new Error(t(locale, 'error.userCancelled'));
    const supplied = url.searchParams.get('client_id');
    const clientId = attempt.clientId || supplied;
    if (url.searchParams.getAll('client_id').length > 1 || !clientId || !/^oaiapp_[A-Za-z0-9_-]{1,190}$/.test(clientId) || (attempt.clientId && supplied && supplied !== attempt.clientId)) throw new Error(t(locale, 'error.clientMismatch'));
    if (url.searchParams.getAll('code').length !== 1) throw new Error(t(locale, 'error.codeDuplicate'));
    const code = field(url.searchParams.get('code'), 'authorization code', locale);
    const id = createHash('sha256').update(clientId).digest('hex').slice(0,24);
    // Retain the issued registration even if code exchange fails. No tokens are saved yet.
    await this.store.transact(data => {
      if (!data.profiles.some(p => p.clientId === clientId)) data.profiles.push({ id, clientId, models: [] });
    }, locale);
    const token = await this.tokenRequest({ grant_type: 'authorization_code', client_id: clientId, code, code_verifier: attempt.verifier, redirect_uri: attempt.redirectUri, resource: RESOURCE }, locale);
    const identity = await this.identity(token.id_token, clientId, attempt.nonce, locale);
    const credentials = this.credentials(token, undefined, locale);
    await this.store.transact(data => {
      if (attempt.revision !== this.loginRevision) throw new Error(t(locale, 'error.loginCancelled'));
      const profile = data.profiles.find(p => p.clientId === clientId);
      if (profile.subject && (profile.subject !== identity.subject || profile.issuer !== identity.issuer)) throw new Error(t(locale, 'error.subjectMismatch'));
      clearTokens(profile);
      Object.assign(profile, identity, credentials, { models: [] }); data.activeProfileId = profile.id;
    }, locale);
    for (const key of this.refreshFailures.keys()) if (key.startsWith(`${id}:`)) this.refreshFailures.delete(key);
    this.changed();
    if (credentials.scopes.includes(PLAN_SCOPE)) {
      try { await this.refreshModels(locale); this.setNotice('notice.connected', {}, locale); }
      catch { this.setNotice('notice.modelsFailed', {}, locale); }
    } else this.setNotice('notice.planNotEnabled', {}, locale);
  }
  async current(profileId, locale = this.locale) {
    const data = await this.store.load(locale);
    const profile = data.profiles.find(p => p.id === (profileId || data.activeProfileId));
    if (!profile?.access_token || !profile.scopes?.includes(PLAN_SCOPE)) throw new Error(t(locale, 'error.planRequired'));
    return profile;
  }
  result(profile, locale = this.locale) {
    if (!profile?.access_token || !profile.scopes?.includes(PLAN_SCOPE)) throw new Error(t(locale, 'error.planDisabled'));
    if (profile.expiresAt <= this.now()) throw new Error(t(locale, 'error.loginExpired'));
    return { token: profile.access_token, profileId: profile.id };
  }
  async refresh(profileId, { force = false, failedToken, locale = this.locale } = {}) {
    locale = normalizeLocale(locale);
    const refreshKey = `${profileId}:${locale}`;
    if (this.refreshes.has(refreshKey)) return this.refreshes.get(refreshKey);
    const work = this.store.transact(async data => {
      const profile = data.profiles.find(p => p.id === profileId);
      if (!profile?.access_token || !profile.scopes?.includes(PLAN_SCOPE)) return { error: t(locale, 'error.planRequired'), terminal: true };
      // Another process may already have rotated the token while we waited for the lock.
      if ((force && failedToken && failedToken !== profile.access_token) || (!force && profile.expiresAt > this.now() + this.preemptMs)) return { ...profile };
      if (profile.earliestRefreshAt > this.now()) {
        if (force || profile.expiresAt <= this.now()) return { error: t(locale, 'error.refreshTooEarly') };
        return { ...profile };
      }
        try {
          const token = await this.tokenRequest({ grant_type: 'refresh_token', client_id: profile.clientId, refresh_token: profile.refresh_token, resource: RESOURCE }, locale);
          if (token.id_token) {
            const identity = await this.identity(token.id_token, profile.clientId, undefined, locale);
            if (identity.subject !== profile.subject || identity.issuer !== profile.issuer) { const e = new Error(t(locale, 'error.refreshIdentity')); e.integrity = true; throw e; }
          }
          Object.assign(profile, this.credentials(token, profile, locale));
        } catch (error) {
          if (terminalRefresh.has(error.code)) { clearTokens(profile); if (data.activeProfileId === profile.id) this.changed(); return { error: t(locale, 'error.authorizationExpired'), terminal: true }; }
          throw error;
        }
      if (!profile.scopes?.includes(PLAN_SCOPE)) { profile.models = []; if (data.activeProfileId === profile.id) this.changed(); return { error: t(locale, 'error.planDisabled'), terminal: true }; }
      return { ...profile };
    }, locale).then(value => {
      if (value.error) { const error = new Error(value.error); error.terminal = value.terminal; throw error; }
      this.refreshFailures.delete(refreshKey); return value;
    }).catch(error => {
      if (!error.terminal && !error.integrity) this.refreshFailures.set(refreshKey, { until: this.now() + 60000, error });
      throw error;
    }).finally(() => { if (this.refreshes.get(refreshKey) === work) this.refreshes.delete(refreshKey); });
    this.refreshes.set(refreshKey, work);
    return work;
  }
  async access(profileId, options = {}) {
    const locale = normalizeLocale(options.locale || this.locale);
    const profile = await this.current(profileId, locale), remaining = profile.expiresAt - this.now();
    if (!options.force) {
      if (remaining > this.preemptMs || (remaining > 0 && profile.earliestRefreshAt > this.now())) return this.result(profile, locale);
      const failed = this.refreshFailures.get(`${profile.id}:${locale}`);
      if (failed?.until > this.now()) {
        if (remaining > 0) return this.result(profile, locale);
        throw failed.error;
      }
      if (remaining > 30000) { void this.refresh(profile.id, { locale }).catch(() => {}); return this.result(profile, locale); }
    }
    try { return this.result(await this.refresh(profile.id, { ...options, locale }), locale); }
    catch (error) {
      if (!options.force && !error.terminal && !error.integrity) {
        const current = await this.current(profile.id, locale);
        if (current.expiresAt > this.now()) return this.result(current, locale);
      }
      throw error;
    }
  }
  /** Retry a rejected request once after refresh; never replay a started stream. */
  async fetchInference(profileId, input, init) {
    const locale = normalizeLocale(this.locale);
    const template = new Request(input, init);
    template.signal.throwIfAborted();
    if (template.url !== `${RESOURCE}/responses`) throw new Error(t(locale, 'error.requestUrl'));
    const send = async token => {
      template.signal.throwIfAborted();
      const headers = new Headers(template.headers); headers.set('authorization', `Bearer ${token}`);
      return this.request(new Request(template.clone(), { headers }), { signal: template.signal }, locale);
    };
    const access = await this.access(profileId, { locale });
    const response = await send(access.token);
    if (response.status !== 401) return response;
    template.signal.throwIfAborted();
    let rotated;
    try { rotated = await this.access(profileId, { force: true, failedToken: access.token, locale }); }
    catch { return response; }
    await response.body?.cancel();
    return send(rotated.token);
  }
  async refreshModels(locale = this.locale) {
    locale = normalizeLocale(locale);
    const access = await this.access(undefined, { locale });
    const res = await this.request(`${RESOURCE}/models`, { headers: { authorization: `Bearer ${access.token}` } }, locale);
    if (!res.ok) throw new Error(t(locale, 'error.modelsRequest', { status: res.status }));
    const data = await res.json();
    if (!Array.isArray(data.models)) throw new Error(t(locale, 'error.modelsFormat'));
    const models = data.models.filter(m => m.visibility === 'list' && typeof m.slug === 'string').map(m => ({ slug: m.slug, display_name: m.display_name, visibility: 'list', context_window: m.context_window, input_modalities: m.input_modalities, supported_reasoning_levels: m.supported_reasoning_levels }));
    await this.store.transact(state => { const p = state.profiles.find(p => p.id === access.profileId); if (p?.access_token) p.models = models; }, locale);
    this.onChange(); return models;
  }
  async select(id, locale = this.locale) {
    locale = normalizeLocale(locale);
    await this.store.transact(data => { if (!data.profiles.some(p => p.id === id)) throw new Error(t(locale, 'error.profileMissing')); data.activeProfileId = id; }, locale);
    this.cancel(); this.changed();
  }
  async rename(id, label, locale = this.locale) {
    locale = normalizeLocale(locale);
    if (typeof label !== 'string' || label.length > 64 || /[\x00-\x1f\x7f]/.test(label)) throw new Error(t(locale, 'error.labelLength'));
    await this.store.transact(data => { const p = data.profiles.find(p => p.id === id); if (!p) throw new Error(t(locale, 'error.profileMissing')); p.label = label.trim(); }, locale);
    this.onChange();
  }
  async signOut(id, locale = this.locale) {
    locale = normalizeLocale(locale);
    this.cancel(); this.changed();
    let revoked = true;
    await this.store.transact(async data => {
      const profile = data.profiles.find(p => p.id === id);
      if (!profile) throw new Error(t(locale, 'error.profileMissing'));
      if (profile.refresh_token) {
        revoked = false;
        try {
          const meta = await this.metadata(locale);
          for (let attempt = 0; attempt < 3; attempt++) {
            try {
              const res = await this.request(meta.revocation_endpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: profile.refresh_token, token_type_hint: 'refresh_token', client_id: profile.clientId }), signal: AbortSignal.timeout(5000) }, locale);
              if (res.status === 200) { revoked = true; break; }
              if (res.status < 500) break;
            } catch {}
            await new Promise(resolve => setTimeout(resolve, 250 * (attempt + 1)));
          }
        } catch {}
      }
      clearTokens(profile);
    }, locale);
    for (const key of this.refreshFailures.keys()) if (key.startsWith(`${id}:`)) this.refreshFailures.delete(key);
    this.setNotice(revoked ? 'notice.signedOut' : 'notice.signOutRevocation', {}, locale);
    this.onChange(); return { revoked };
  }
}
