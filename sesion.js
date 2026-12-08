/* ════════════════════════════════════════════════════════════════
   EMOCIONA 5D — SESIÓN (archivo común a todas las páginas)

   Cómo funciona:
   · Al entrar, Google da un "código" que se le pasa al flujo de n8n
     "Suite — Sesión". n8n lo cambia por una llave de larga duración, la guarda
     en la pestaña "Suite_Sesiones" y devuelve a la app una CLAVE DE DISPOSITIVO.
   · Cada hora, la app pide a n8n una llave nueva con esa clave: sin ventanas,
     sin clics. Mientras la app de Google Cloud esté "En pruebas", Google
     caduca la llave larga a los 7 días: entonces sale un botón para volver a
     entrar (un clic) y se sigue donde se estaba.
   · Si algo falla, la página NO se queda colgada: sale arriba la franja
     "Reconectar con Google" y, al pulsarla, lo que estaba esperando continúa.
   · Sesiones antiguas (sin clave de dispositivo): se renuevan como antes,
     y si el navegador bloquea la ventanita, sale la misma franja.

   Uso en las páginas: renovarToken() y renovarTokenSiNecesario(), igual que antes.
   La página tiene que declarar su propia variable "sesion" (como ya hacen todas).
   ════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  const CONF = {
    CLIENT_ID: '439474376295-jjs3q4nki5pkpc9fc9qfcdmp4ldlj1vh.apps.googleusercontent.com',
    SCOPES: 'openid email profile https://www.googleapis.com/auth/spreadsheets https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/calendar.readonly https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/drive.readonly',
    AUTH_URL: 'https://emociona5d.app.n8n.cloud/webhook/suite/auth',
    CLAVE: 'emociona_session',
    DIAS_SESION: 30
  };

  // ── Utilidades ──
  function sesPagina() { try { return sesion; } catch (e) { return null; } } // la variable "sesion" de cada página
  function leerGuardada() { try { return JSON.parse(localStorage.getItem(CONF.CLAVE) || 'null'); } catch (e) { return null; } }
  function guardar(s) { try { localStorage.setItem(CONF.CLAVE, JSON.stringify(s)); } catch (e) {} }

  function aplicarLlave(s, d) {
    s.access_token  = d.access_token;
    s.token_expiry  = Date.now() + (Number(d.expires_in) || 3600) * 1000;
    if (d.deviceKey) s.deviceKey = d.deviceKey;
    s.session_expiry = Date.now() + CONF.DIAS_SESION * 24 * 60 * 60 * 1000;
    guardar(s);
  }

  // Carga la librería de Google si la página no la tiene, y espera a que esté lista
  let _gisPromesa = null;
  function cargarGoogle() {
    if (typeof google !== 'undefined' && google.accounts && google.accounts.oauth2) return Promise.resolve();
    if (_gisPromesa) return _gisPromesa;
    _gisPromesa = new Promise((resolve, reject) => {
      if (!document.querySelector('script[src*="accounts.google.com/gsi/client"]')) {
        const sc = document.createElement('script');
        sc.src = 'https://accounts.google.com/gsi/client'; sc.async = true;
        document.head.appendChild(sc);
      }
      const ini = Date.now();
      const t = setInterval(() => {
        if (typeof google !== 'undefined' && google.accounts && google.accounts.oauth2) { clearInterval(t); resolve(); }
        else if (Date.now() - ini > 10000) { clearInterval(t); _gisPromesa = null; reject(new Error('No se pudo cargar Google. Revisa la conexión.')); }
      }, 100);
    });
    return _gisPromesa;
  }

  async function pedirN8n(cuerpo) {
    const r = await fetch(CONF.AUTH_URL, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cuerpo)
    });
    if (!r.ok) throw new Error('n8n ' + r.status);
    return await r.json();
  }

  // ¿Está activo el flujo de n8n? (si no, la Suite sigue funcionando como antes)
  let _n8nOk = null;
  async function comprobarN8n() {
    if (_n8nOk !== null) return _n8nOk;
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 6000);
      const r = await fetch(CONF.AUTH_URL, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accion: 'ping' }), signal: ctrl.signal
      });
      clearTimeout(t);
      const d = r.ok ? await r.json() : null;
      _n8nOk = !!(d && d.ok);
    } catch (e) { _n8nOk = false; }
    return _n8nOk;
  }

  // ── ENTRAR con Google (necesita un clic) → n8n → { access_token, expires_in, deviceKey, email, name, picture } ──
  function entrarConGoogle(loginHint) {
    return cargarGoogle().then(() => new Promise((resolve, reject) => {
      const opciones = {
        client_id: CONF.CLIENT_ID,
        scope: CONF.SCOPES,
        ux_mode: 'popup',
        prompt: 'consent', // así Google siempre entrega la llave de larga duración
        callback: async (resp) => {
          if (!resp || resp.error || !resp.code) { reject(new Error((resp && resp.error) || 'Google no dio permiso')); return; }
          try {
            const d = await pedirN8n({ accion: 'entrar', code: resp.code });
            if (!d || !d.ok) {
              reject(new Error(d && d.motivo === 'cuenta_no_permitida'
                ? 'Este correo no tiene acceso a la aplicación.'
                : 'No se pudo completar el acceso (' + ((d && d.motivo) || 'sin respuesta') + ').'));
              return;
            }
            resolve(d);
          } catch (e) { reject(new Error('No hay conexión con el servidor de la Suite. Inténtalo de nuevo.')); }
        },
        error_callback: (err) => reject(new Error(err && err.type === 'popup_closed'
          ? 'Se cerró la ventana de Google antes de terminar.'
          : 'El navegador no dejó abrir la ventana de Google.'))
      };
      if (loginHint) opciones.login_hint = loginHint;
      google.accounts.oauth2.initCodeClient(opciones).requestCode();
    }));
  }

  // ── Método antiguo (llave de 1 hora con ventanita). Solo para sesiones sin clave de dispositivo ──
  let _tokenCliente = null;
  function pedirTokenClasico(s, conClic) {
    return cargarGoogle().then(() => new Promise((resolve, reject) => {
      let terminado = false;
      const fin = (fn, v) => { if (!terminado) { terminado = true; clearTimeout(reloj); fn(v); } };
      // Sin respuesta en 20 s (ventana bloqueada sin aviso): se da por fallido, nunca se queda colgado
      const reloj = setTimeout(() => fin(reject, new Error('sin respuesta de Google')), conClic ? 120000 : 20000);
      if (!_tokenCliente) {
        _tokenCliente = google.accounts.oauth2.initTokenClient({ client_id: CONF.CLIENT_ID, scope: CONF.SCOPES, callback: () => {} });
      }
      _tokenCliente.callback = (tr) => {
        if (!tr || tr.error || !tr.access_token) { fin(reject, new Error((tr && tr.error) || 'sin llave')); return; }
        aplicarLlave(s, tr);
        fin(resolve);
      };
      _tokenCliente.error_callback = (err) => fin(reject, new Error((err && err.type) || 'ventana bloqueada'));
      _tokenCliente.requestAccessToken({ prompt: '', login_hint: s.email || undefined });
    }));
  }

  // ── FRANJA "Reconectar con Google" ──
  let _franja = null, _esperando = [];
  function pedirReconexion(s, texto) {
    return new Promise((resolve, reject) => {
      _esperando.push({ resolve, reject });
      mostrarFranja(s, texto);
    });
  }
  function mostrarFranja(s, texto) {
    if (!_franja) {
      _franja = document.createElement('div');
      _franja.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:99999;background:#A7228C;color:#fff;'
        + 'font-family:inherit;font-size:14px;padding:10px 14px;display:flex;gap:12px;align-items:center;'
        + 'justify-content:center;flex-wrap:wrap;box-shadow:0 2px 10px rgba(0,0,0,.2)';
      _franja.innerHTML = '<span data-t></span>'
        + '<button data-b style="background:#fff;color:#A7228C;border:none;border-radius:8px;padding:7px 16px;'
        + 'font-weight:600;font-size:14px;cursor:pointer;font-family:inherit">Reconectar con Google</button>'
        + '<span data-e style="width:100%;text-align:center;font-size:12px;opacity:.9"></span>';
      document.body.appendChild(_franja);
      _franja.querySelector('[data-b]').addEventListener('click', () => reconectar(s));
    }
    _franja.querySelector('[data-t]').textContent = texto || 'La conexión con Google ha caducado.';
    _franja.querySelector('[data-e]').textContent = '';
    _franja.style.display = 'flex';
  }

  async function reconectar(s) {
    const btn = _franja.querySelector('[data-b]');
    const err = _franja.querySelector('[data-e]');
    btn.disabled = true; btn.textContent = 'Conectando…'; err.textContent = '';
    try {
      if (_n8nOk) {
        const d = await entrarConGoogle(s.email);
        if (s.email && d.email && d.email.toLowerCase() !== s.email.toLowerCase()) {
          throw new Error('Has elegido otra cuenta (' + d.email + '). Usa ' + s.email + '.');
        }
        aplicarLlave(s, d);
      } else {
        await pedirTokenClasico(s, true);
      }
      _franja.style.display = 'none';
      const lista = _esperando; _esperando = [];
      lista.forEach(p => p.resolve()); // lo que estaba esperando continúa solo
    } catch (e) {
      err.textContent = e.message;
    } finally {
      btn.disabled = false; btn.textContent = 'Reconectar con Google';
    }
  }

  // ── RENOVAR (una sola renovación a la vez, aunque la pidan varias partes de la página) ──
  let _renovando = null;
  function renovarToken() {
    if (_renovando) return _renovando;
    _renovando = (async () => {
      const s = sesPagina();
      if (!s) throw new Error('Sin sesión');

      // 1. ¿Otra pestaña ya consiguió una llave nueva? Se aprovecha.
      const g = leerGuardada();
      if (g && g.access_token && g.access_token !== s.access_token && g.token_expiry > Date.now() + 5 * 60 * 1000) {
        s.access_token = g.access_token; s.token_expiry = g.token_expiry;
        if (g.deviceKey) s.deviceKey = g.deviceKey;
        return;
      }

      // 2. Con clave de dispositivo: n8n da una llave nueva en silencio
      if (s.deviceKey) {
        let d = null;
        try { d = await pedirN8n({ accion: 'renovar', deviceKey: s.deviceKey }); }
        catch (e) { d = { ok: false, motivo: 'red' }; }
        if (d && d.ok) { aplicarLlave(s, d); return; }
        if (d && d.motivo === 'red') {
          await pedirReconexion(s, 'No hay conexión con el servidor de la Suite. Revisa internet y pulsa para reintentar.');
          return;
        }
        // Llave semanal caducada o dispositivo desconocido → volver a entrar
        delete s.deviceKey; guardar(s);
        _n8nOk = true;
        await pedirReconexion(s, 'Tu acceso semanal ha caducado. Pulsa para volver a entrar (es un momento).');
        return;
      }

      // 3. Sesión antigua: método de siempre; si el navegador lo bloquea, franja con botón
      try { await pedirTokenClasico(s, false); return; } catch (e) { /* sigue abajo */ }
      await comprobarN8n();
      await pedirReconexion(s, 'La conexión con Google ha caducado.');
    })().finally(() => { _renovando = null; });
    return _renovando;
  }

  async function renovarTokenSiNecesario() {
    const s = sesPagina();
    if (!s || !s.token_expiry || Date.now() > s.token_expiry - 5 * 60 * 1000) await renovarToken();
  }

  // ── En segundo plano: renovar antes de que caduque (solo con clave de dispositivo: sin ventanas) ──
  function renovarEnSegundoPlano() {
    const s = sesPagina();
    if (!s || !s.deviceKey || document.visibilityState !== 'visible') return;
    if (s.token_expiry && Date.now() > s.token_expiry - 10 * 60 * 1000) renovarToken().catch(() => {});
  }

  // ── Si la página se abrió otro día, recargarla al volver a ella ──
  // (cada mañana se ordena la hoja: una página abierta desde ayer guardaría en filas equivocadas)
  const _diaCarga = new Date().toDateString();
  function comprobarCambioDeDia() {
    if (document.visibilityState === 'visible' && new Date().toDateString() !== _diaCarga && sesPagina()) {
      location.reload();
    }
  }

  document.addEventListener('visibilitychange', () => { comprobarCambioDeDia(); renovarEnSegundoPlano(); });
  window.addEventListener('focus', comprobarCambioDeDia);
  setInterval(renovarEnSegundoPlano, 60 * 1000);
  // Dejar preparada la librería de Google y saber si n8n está activo (para que el botón responda al instante)
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => { cargarGoogle().catch(() => {}); comprobarN8n(); });
  else { cargarGoogle().catch(() => {}); comprobarN8n(); }

  // ── Lo que usan las páginas ──
  window.renovarToken = renovarToken;
  window.renovarTokenSiNecesario = renovarTokenSiNecesario;
  window.SuiteSesion = { CONF, entrarConGoogle, comprobarN8n, cargarGoogle, guardar };
})();
