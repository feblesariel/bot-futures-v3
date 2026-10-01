import React from 'react';
export function PageContainer({ children, ...props }) { return <main className="page-container" {...props}>{children}</main>; }
export function PageHeader({ title, description, children }) { return <header className="section-intro"><div><h1>{title}</h1>{description && <p className="hint">{description}</p>}</div>{children}</header>; }
export function Card({ title, children, extra, className = '' }) { return <section className={`card ${className}`}><div className="card-head"><h2>{title}</h2>{extra}</div>{children}</section>; }
export const Section = Card;
export function MetricCard({ label, value, sub, help, tone = '', className='' }) { return <div className={`metric ${tone} ${className}`}><span title={help || sub || label}>{label}</span><strong title={typeof value==='string'?value:undefined}>{value ?? '—'}</strong>{sub && <small>{sub}</small>}</div>; }
export function EmptyState({ children }) { return <div className="empty">{children}</div>; }
export function Badge({ children, tone = '', size = 'md' }) { return <span className={`badge badge-${size === 'sm' ? 'sm' : 'md'} ${tone}`}>{children}</span>; }
export function Button({ children, loading = false, variant = '', className = '', disabled, ...props }) { return <button className={`button ${variant} ${className}`} disabled={disabled || loading} aria-busy={loading} {...props}>{loading && <span className="spinner" aria-hidden="true" />}{children}</button>; }
export function Input(props) { return <input {...props} />; }
export function Select({ children, ...props }) { return <select {...props}>{children}</select>; }
export function FormField({ label, help, children }) { return <label>{label}{children}{help && <small>{help}</small>}</label>; }
export function Alert({ children, tone = 'warn' }) { return <div className={`alert ${tone}`} role="status">{children}</div>; }
export function Modal({ title, children, close, className = '' }) {
  const dialog = React.useRef(null);
  const closeRef = React.useRef(close);
  const titleId = React.useId();
  closeRef.current = close;
  React.useEffect(() => {
    const previousFocus = document.activeElement;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const visible = element => {
      if (!element.getClientRects().length) return false;
      for (let parent=element.parentElement; parent && parent!==dialog.current; parent=parent.parentElement)
        if (parent.tagName==='DETAILS' && !parent.open && !parent.querySelector(':scope > summary')?.contains(element)) return false;
      return true;
    };
    const focusable = () => [...(dialog.current?.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], summary, [tabindex="0"]') || [])].filter(visible);
    (focusable()[0] || dialog.current)?.focus();
    const onKey = event => {
      if (event.key === 'Escape') { event.preventDefault(); closeRef.current(); }
      if (event.key !== 'Tab') return;
      const items = focusable();
      if (!items.length) { event.preventDefault(); dialog.current?.focus(); return; }
      const first = items[0], last = items.at(-1);
      if (event.shiftKey && (document.activeElement === first || !dialog.current?.contains(document.activeElement))) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && (document.activeElement === last || !dialog.current?.contains(document.activeElement))) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = previousOverflow;
      if (previousFocus?.isConnected) previousFocus.focus();
    };
  }, []);
  return <div className="modal-backdrop" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) close(); }}><section ref={dialog} tabIndex={-1} className={`modal card ${className}`} role="dialog" aria-modal="true" aria-labelledby={titleId}><div className="card-head"><h2 id={titleId}>{title}</h2><Button variant="ghost" onClick={close}>Cerrar</Button></div>{children}</section></div>;
}
export function LoadingState({ text = 'Cargando información…' }) { return <div className="section-loading" role="status"><div className="spinner" /><span>{text}</span></div>; }
export function ErrorState({ message, retry = () => window.location.reload() }) { return <div className="section-error" role="alert"><h2>No se pudo cargar esta sección</h2><p>{message || 'Ocurrió un problema al consultar el servidor.'}</p><Button variant="primary" onClick={retry}>Reintentar</Button></div>; }
export function Pagination({ page, pages, setPage }) { return pages <= 1 ? null : <div className="pager"><Button variant="small ghost" disabled={page <= 1} onClick={() => setPage(page - 1)}>Anterior</Button><span>Página {page} de {pages}</span><Button variant="small ghost" disabled={page >= pages} onClick={() => setPage(page + 1)}>Siguiente</Button></div>; }
export function DataTable({ headers, rows = [], empty, loading, error }) {
  const labeled = rows.map(row => React.cloneElement(row, {}, React.Children.map(row.props.children, (cell, index) => React.isValidElement(cell) ? React.cloneElement(cell, { 'data-label': headers[index] }) : cell)));
  return loading ? <LoadingState /> : error ? <ErrorState message={error} /> : <div className="table-wrap"><table><thead><tr>{headers.map(header => <th key={header} scope="col">{header}</th>)}</tr></thead><tbody>{rows.length ? labeled : <tr><td colSpan={headers.length}><EmptyState>{empty}</EmptyState></td></tr>}</tbody></table></div>;
}
export function AppShell({ children }) { return <div className="shell">{children}</div>; }
export function Sidebar({ children }) { return <aside className="sidebar">{children}</aside>; }
export function PageToolbar({ children }) { return <div className="page-toolbar">{children}</div>; }
export function MetricGrid({ children }) { return <div className="metrics">{children}</div>; }
export function BadgeGroup({ children }) { return <div className="badge-group">{children}</div>; }
export function ButtonGroup({ children }) { return <div className="button-group">{children}</div>; }
export const InlineActions = ButtonGroup;
export function Drawer(props) { return <Modal {...props} />; }
export function StatusIndicator({ label, state, tone }) { return <div className="connection-item"><span>{label}</span><Badge tone={tone}>{state}</Badge></div>; }
export function FilterBar({ children }) { return <div className="filter-bar">{children}</div>; }
export function Tooltip({ label, children }) { return <span className="tooltip" tabIndex="0" aria-label={label}>{children}<span role="tooltip">{label}</span></span>; }
