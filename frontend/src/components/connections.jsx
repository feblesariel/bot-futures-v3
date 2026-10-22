import React, { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { useApiResource } from '../trading-context';
import { PageHeader, Card, Badge, Button, FormField, ErrorState, LoadingState, AdvancedSection, Alert, Modal, DataTimestamp } from './ui';

const notifications = { engine: 'Inicio, pausa y recuperación del bot', entry: 'Posición abierta', partial: 'Parcial realizada', close: 'Posición cerrada', risk: 'Bloqueo de riesgo', incident: 'Incidentes importantes' };
function ConnectionFacts({ rows }) {
  return <dl className="compact-details connection-facts">{rows.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>;
}
function ConnectionEditor({ kind, connection, close, saved, refresh }) {
  const binance = kind === 'binance', configured = connection.credentialsConfigured;
  const [key, setKey] = useState(''), [secret, setSecret] = useState(''),
    [token, setToken] = useState(''), [chat, setChat] = useState(''),
    [busy, setBusy] = useState(false), [error, setError] = useState(null), [notice, setNotice] = useState(null);
  const flight = useRef(false), firstInput = useRef(null);
  useEffect(() => { firstInput.current?.focus(); }, []);
  async function perform(job, finish = false) {
    if (flight.current) return;
    flight.current = true; setBusy(true); setError(null); setNotice(null);
    try {
      const result = await job();
      if (result?.ok === false) throw { code: binance ? 'BINANCE_CONNECTION_CHECK_FAILED' : 'TELEGRAM_TEST_FAILED' };
      if (finish) saved();
      else { await refresh(); setNotice('Preferencias actualizadas.'); }
    } catch (e) { setError(e); }
    finally { flight.current = false; setBusy(false); }
  }
  const valid = binance ? key.trim() && secret.trim() : token.trim() && chat.trim();
  function submit(e) {
    e.preventDefault();
    if (!valid) return;
    void perform(() => api.post('/' + kind, binance ? { apiKey: key, apiSecret: secret } : { token, chatId: chat, enabled: true }), true);
  }
  return <Modal className="connection-modal" title={(configured ? 'Editar ' : 'Configurar ') + (binance ? 'Binance' : 'Telegram')}
    description={binance ? 'Estas credenciales se utilizan únicamente para operar en LIVE. No se requiere permiso de retiro.' : 'Configurá el bot y el destino de las notificaciones.'}
    close={() => { if (!flight.current) close(); }}>
    <form onSubmit={submit} aria-busy={busy}>
      <div className="connection-form">
        {error && <ErrorState error={error} />}
        {notice && <Alert tone="good">{notice}</Alert>}
        {binance ? <>
          <FormField label="API Key" description={configured ? 'Ingresá la clave completa para reemplazar las credenciales.' : undefined}>
            <input ref={firstInput} required disabled={busy} autoComplete="off" value={key} placeholder={configured ? connection.apiKeyMasked : undefined} onChange={e => setKey(e.target.value)} />
          </FormField>
          <FormField label="API Secret" description={configured ? 'El secreto guardado nunca se muestra.' : undefined}>
            <input required disabled={busy} type="password" autoComplete="new-password" value={secret} placeholder={configured ? 'Ingresar nuevo secret para reemplazar' : undefined} onChange={e => setSecret(e.target.value)} />
          </FormField>
        </> : <>
          <FormField label="Token del bot" description="Token proporcionado por BotFather.">
            <input ref={firstInput} required disabled={busy} type="password" autoComplete="new-password" value={token} placeholder={configured ? 'Ingresar nuevo token para reemplazar' : undefined} onChange={e => setToken(e.target.value)} />
          </FormField>
          <FormField label="Chat de destino" description="ID del usuario, grupo o canal de destino.">
            <input required disabled={busy} value={chat} placeholder={configured ? connection.chatIdMasked : undefined} onChange={e => setChat(e.target.value)} />
          </FormField>
          {configured && <AdvancedSection title="Notificaciones importantes">
            <div className="connection-form">
              <Button type="button" variant="ghost" disabled={busy} onClick={() => perform(() => api.post('/telegram', { enabled: !connection.enabled }))}>{connection.enabled ? 'Desactivar notificaciones' : 'Activar notificaciones'}</Button>
              {Object.entries(notifications).map(([key, label]) => <label className="check-field" key={key}><input type="checkbox" disabled={busy} checked={connection.notificationPreferences?.[key] !== false} onChange={e => perform(() => api.put('/telegram/preferences', { [key]: e.target.checked }))} />{label}</label>)}
            </div>
          </AdvancedSection>}
        </>}
      </div>
      <div className="modal-actions">
        <Button type="button" variant="ghost" disabled={busy} onClick={close}>Cancelar</Button>
        <Button type="submit" variant="primary" loading={busy} disabled={!valid}>{binance ? 'Guardar credenciales' : 'Guardar Telegram'}</Button>
      </div>
    </form>
  </Modal>;
}
export default function Connections() {
  const r = useApiResource('/config'), [editing, setEditing] = useState(null), [deleting, setDeleting] = useState(null),
    [busy, setBusy] = useState(false), [error, setError] = useState(null), [result, setResult] = useState(null);
  const flight = useRef(false);
  async function run(job, message, deleted = false) {
    if (flight.current) return;
    flight.current = true; setBusy(true); setError(null); setResult(null);
    try {
      const value = await job();
      if (value?.ok === false) throw { code: 'BINANCE_CONNECTION_CHECK_FAILED' };
      if (deleted) setDeleting(null);
      setResult(message); await r.reload();
    } catch (e) { setError(e); }
    finally { flight.current = false; setBusy(false); }
  }
  function edit(kind) { setError(null); setResult(null); setEditing(kind); }
  function saved() {
    setEditing(null); setResult('Credenciales guardadas.');
    void r.reload().catch(setError);
  }
  if (!r.data) return r.error ? <ErrorState error={r.error} retry={r.reload} /> : <LoadingState />;
  const b = r.data.binance || {}, t = r.data.telegram || {}, bc = b.credentialsConfigured, tc = t.credentialsConfigured;
  const bstate = !bc ? 'No configurado' : b.status === 'ERROR' ? 'Error' : b.status === 'CONNECTED' ? 'Verificado' : 'Configurado';
  const tstate = !t.enabled ? 'Deshabilitado' : !tc ? 'Faltan credenciales' : t.status === 'CONNECTED' ? 'Operativo' : t.status === 'INVALID_CREDENTIALS' ? 'Credenciales inválidas' : ['ERROR','TEMPORARY_ERROR'].includes(t.status) ? 'Fallo temporal' : t.status === 'MESSAGE_REJECTED' ? 'Mensaje rechazado' : 'Sin verificar';
  return <>
    <PageHeader title="Conexiones" description="Acceso a Binance Futures y notificaciones. Las claves se almacenan cifradas." />
    <div className="connections-grid">
      <Card className="connection-card" title="Binance" extra={<Badge tone={bstate === 'Error' ? 'danger' : bstate === 'Verificado' ? 'good' : 'neutral'}>{bstate}</Badge>}>
        <ConnectionFacts rows={[
          ['API Key', b.apiKeyMasked || 'Sin configurar'],
          ['Estado de conexión', bc ? b.status === 'CONNECTED' ? 'Conexión verificada' : b.status === 'ERROR' ? 'Falló la última verificación' : 'Pendiente de verificación' : 'Pendiente de configuración'],
          ['Permiso de trading', !bc ? '—' : b.verification?.canTrade == null ? 'Sin verificar' : b.verification.canTrade ? 'Disponible · sólo LIVE' : 'No autorizado'],
          ['Modo de posición', !bc ? '—' : b.verification?.positionMode === 'ONE_WAY' ? 'Unidireccional' : b.verification?.positionMode === 'HEDGE' ? 'Cobertura' : 'Sin verificar'],
          ['Margen', 'Aislado por contrato · requerido para LIVE'],
          ['Stablecoins', (b.verification?.assets || []).join(' · ') || (bc ? 'Sin verificar' : '—')],
          ['Verificación', b.lastVerifiedAt ? <DataTimestamp timestamp={b.lastVerifiedAt} source="Última verificación Binance" /> : 'Sin registro'],
        ]} />
        <p className="hint">PAPER utiliza datos públicos. Las credenciales sólo son necesarias para LIVE.</p>
        <div className="connection-actions">
          {bc ? <><Button variant="ghost" loading={busy} onClick={() => run(() => api.post('/binance/test'), 'Conexión Futures verificada en lectura.')}>Verificar conexión</Button><Button variant="ghost" disabled={busy} onClick={() => edit('binance')}>Editar</Button><Button variant="danger ghost" disabled={busy} onClick={() => { setError(null); setDeleting('binance'); }}>Eliminar</Button></> : <Button variant="primary" disabled={busy} onClick={() => edit('binance')}>Configurar Binance</Button>}
        </div>
      </Card>
      <Card className="connection-card" title="Telegram" extra={<Badge tone={tstate==='Operativo'?'good':tstate==='Credenciales inválidas'?'danger':tstate==='Fallo temporal'?'warn':'neutral'}>{tstate}</Badge>}>
        <ConnectionFacts rows={[
          ['Estado', tstate],
          ['Bot', tc ? 'Configurado' : 'Sin configurar'], ['Chat', t.chatIdMasked || 'Sin configurar'],
          ['Prueba', t.lastVerifiedAt ? <DataTimestamp timestamp={t.lastVerifiedAt} source="Última prueba Telegram" /> : 'Sin registro'],
        ]} />
        <p className="hint">Se notifican únicamente eventos operativos importantes.</p>
        <div className="connection-actions">
          {tc ? <>{t.enabled && <Button variant="ghost" loading={busy} onClick={() => run(() => api.post('/telegram/test'), 'Mensaje de prueba enviado.')}>Enviar prueba</Button>}<Button variant="ghost" disabled={busy} onClick={() => edit('telegram')}>Editar</Button><Button variant="danger ghost" disabled={busy} onClick={() => { setError(null); setDeleting('telegram'); }}>Eliminar</Button></> : <Button variant="primary" disabled={busy} onClick={() => edit('telegram')}>Configurar Telegram</Button>}
        </div>
      </Card>
    </div>
    {editing && <ConnectionEditor kind={editing} connection={editing === 'binance' ? b : t} close={() => setEditing(null)} saved={saved} refresh={r.reload} />}
    {deleting && <Modal title={deleting === 'binance' ? 'Eliminar credenciales de Binance' : 'Eliminar Telegram'} close={() => { if (!flight.current) { setDeleting(null); setError(null); } }}>
      <p>{deleting === 'binance' ? 'Trading Bot V3 dejará de poder utilizar LIVE hasta configurar nuevas credenciales. PAPER seguirá funcionando.' : 'Trading Bot V3 dejará de enviar notificaciones por Telegram hasta configurar una nueva conexión.'}</p>
      {error && <ErrorState error={error} />}
      <div className="modal-actions"><Button variant="ghost" disabled={busy} onClick={() => { setDeleting(null); setError(null); }}>Cancelar</Button><Button variant="danger" loading={busy} onClick={() => run(() => api.delete('/' + deleting), 'Conexión eliminada.', true)}>Eliminar</Button></div>
    </Modal>}
    {!deleting && error && <ErrorState error={error} />}
    {result && <Alert tone="good">{result}</Alert>}
  </>;
}
