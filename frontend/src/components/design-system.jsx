import React, { useEffect, useId, useRef, useState } from "react";
import { status, dataTimestamp, timestampDateTime, date, timelineTime } from "../format";
import { presentError } from "../errors";
export function Icon({ name = "grid", size = 20 }) {
  const paths = {
    grid: (
      <>
        <rect x="3" y="3" width="7" height="7" rx="1.5" />
        <rect x="14" y="3" width="7" height="7" rx="1.5" />
        <rect x="3" y="14" width="7" height="7" rx="1.5" />
        <rect x="14" y="14" width="7" height="7" rx="1.5" />
      </>
    ),
    chart: (
      <>
        <path d="M3 20h18M4 16l5-6 4 3 7-9" />
      </>
    ),
    history: <><path d="M3 11a9 9 0 1 1 2.7 7M3 4v7h7M12 7v5l3 2" /></>,
    market: (
      <>
        <path d="M6 3v18M12 3v18M18 3v18" />
        <rect x="4" y="7" width="4" height="7" rx="1" />
        <rect x="10" y="5" width="4" height="6" rx="1" />
        <rect x="16" y="11" width="4" height="6" rx="1" />
      </>
    ),
    routes: (
      <>
        <circle cx="5" cy="5" r="2" />
        <circle cx="19" cy="12" r="2" />
        <circle cx="5" cy="19" r="2" />
        <path d="m7 6 10 5M7 18l10-5" />
      </>
    ),
    settings: (
      <>
        <path d="M4 6h16M4 12h16M4 18h16" />
        <circle cx="8" cy="6" r="2" />
        <circle cx="16" cy="12" r="2" />
        <circle cx="10" cy="18" r="2" />
      </>
    ),
    exchange: (
      <>
        <path d="M4 7h16l-4-4M20 17H4l4 4" />
      </>
    ),
    menu: <path d="M4 6h16M4 12h16M4 18h16" />,
    close: <path d="m6 6 12 12M18 6 6 18" />,
    play: <path d="m8 5 11 7-11 7z" />,
    stop: <rect x="6" y="6" width="12" height="12" rx="2" />,
    arrow: <path d="M5 12h14m-5-5 5 5-5 5" />,
    logout: (
      <>
        <path d="M10 5H5v14h5M10 12h11m-4-4 4 4-4 4" />
      </>
    ),
  };
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths[name] || paths.grid}
    </svg>
  );
}
export function PageHeader({ title, description, children }) {
  return (
    <header className="page-header">
      <div className="page-header-copy">
        <h1>{title}</h1>
        {description && <p>{description}</p>}
      </div>
      {children && <div className="page-actions">{children}</div>}
    </header>
  );
}
export function Card({ title, description, children, extra, className = "" }) {
  return (
    <section className={"card " + className}>
      {(title || extra) && (
        <div className="card-head">
          <div className="card-heading-row">
            <h2>{title}</h2>
            {extra}
          </div>
          {description && <p className="hint">{description}</p>}
        </div>
      )}
      {children}
    </section>
  );
}
export const Section = Card;
export function DataTimestamp({ timestamp, source = "Corte de datos", compact = false }) {
  const text = dataTimestamp(timestamp);
  return text ? <time className={'data-timestamp' + (compact ? ' data-timestamp-compact' : '')} dateTime={timestampDateTime(timestamp)} title={`${source} · ${date(timestamp)} · hora local`}>{compact ? timelineTime(timestamp) : text}</time> : null;
}
export function DataMetadata({ children }) {
  return <div className="data-metadata">{children}</div>;
}
export function EventTimestamp({ timestamp, label, compact = false, stacked = false }) {
  const dateTime = timestampDateTime(timestamp);
  const text = dateTime ? compact ? timelineTime(timestamp) : date(timestamp) : "Sin registro";
  const split = stacked && dateTime && !compact;
  const [day, time] = split ? text.split(' ') : [];
  const content = split
    ? <><span>{label && `${label}: `}{day}</span><small>{time}</small></>
    : <>{label && `${label}: `}{text}</>;
  return dateTime
    ? <time className={'event-timestamp' + (split ? ' event-timestamp-stacked' : '')} dateTime={dateTime} title={`${label || 'Evento'} · ${date(timestamp)} · hora local`}>{content}</time>
    : <span className="event-timestamp">{content}</span>;
}
export function MetricCard({
  label,
  value,
  sub,
  help,
  tone = "",
  className = "",
}) {
  return (
    <div className={"metric " + tone + " " + className}>
      <span title={help}>{label}</span>
      <strong>{value ?? "—"}</strong>
      {sub && <small>{sub}</small>}
    </div>
  );
}
export function Badge({ children, tone = "", size = "md", className = "" }) {
  return <span className={"badge " + tone + " badge-" + size + " " + className}>{children}</span>;
}
export function DirectionBadge({ side }) {
  return <Badge className="direction-badge" tone={side === "LONG" ? "good" : side === "SHORT" ? "danger" : "neutral"}>{side}</Badge>;
}
export function StatusBadge({ state, configured = true }) {
  return (
    <Badge
      tone={
        !configured
          ? "neutral"
          : state === "RUNNING"
            ? "good"
            : ["DEGRADED", "ERROR", "RECOVERY_REQUIRED"].includes(state)
              ? "warn"
              : "neutral"
      }
    >
      <i className="status-dot" />
      {!configured ? "No configurado" : status(state)}
    </Badge>
  );
}
export function Button({
  children,
  variant = "",
  className = "",
  loading = false,
  disabled,
  ...props
}) {
  return (
    <button
      className={"button " + variant + " " + className}
      disabled={disabled || loading}
      aria-busy={loading}
      {...props}
    >
      {loading ? <span className="spinner" /> : null}
      {children}
    </button>
  );
}
export function NumericInput({
  value,
  onValueChange,
  precision = 4,
  min,
  max,
  minExclusive = false,
  maxExclusive = false,
  integer = false,
  ...props
}) {
  const display = (number) =>
      number === "" || number == null
        ? ""
        : new Intl.NumberFormat("es-AR", {
            useGrouping: false,
            maximumFractionDigits: precision,
          }).format(Number(number)),
    [text, setText] = useState(() => display(value)),
    focused = useRef(false);
  useEffect(() => {
    if (!focused.current) setText(display(value));
  }, [value, precision]);
  return (
    <input
      {...props}
      type="text"
      inputMode="decimal"
      value={text}
      min={min}
      max={max}
      aria-valuemin={min}
      aria-valuemax={max}
      onFocus={() => {
        focused.current = true;
      }}
      onBlur={() => {
        focused.current = false;
        setText(display(value));
      }}
      onChange={(e) => {
        const next = e.target.value;
        if (!/^-?\d*(?:[.,]\d*)?$/.test(next)) return;
        const value=Number(next.replace(",","."));
        const invalid=next!==""&&((min!=null&&(minExclusive?value<=min:value<min))||(max!=null&&(maxExclusive?value>=max:value>max))||(integer&&!Number.isInteger(value)));
        e.target.setCustomValidity(invalid?"Revisá los límites indicados para este campo.":"");
        setText(next);
        if (next === "") onValueChange("");
        else if (Number.isFinite(Number(next.replace(",", "."))))
          onValueChange(Number(next.replace(",", ".")));
      }}
    />
  );
}
export function FieldHelp({ description }) {
  return (
    <div className="field-help">
      {description && <p>{description}</p>}
    </div>
  );
}
export function FormField({
  controlId,
  label,
  help,
  children,
  description,
  unit,
  defaultValue,
  range,
  effect,
}) {
  const generatedId = useId(), id = controlId || generatedId;
  return (
    <div className="form-field">
      <label htmlFor={id}>{label}</label>
      {React.Children.map(children, (child) =>
        React.isValidElement(child) &&
        (["input", "select", "textarea"].includes(child.type) ||
          child.type === NumericInput)
          ? React.cloneElement(child, { id })
          : child,
      )}
      {range && <small className="field-limits">{range}</small>}
      {(help || description) && (
        <FieldHelp
          description={description || help}
          unit={unit}
          defaultValue={defaultValue}
          range={range}
          effect={effect}
        />
      )}
    </div>
  );
}
export function AdvancedSection({
  title = "Opciones avanzadas",
  description,
  children,
  open = false,
}) {
  return (
    <details className="advanced-section" open={open || undefined}>
      <summary>
        <span>
          {title}
          {description && <small>{description}</small>}
        </span>
        <span className="advanced-toggle" aria-hidden="true">+</span>
      </summary>
      <div className="advanced-body">{children}</div>
    </details>
  );
}
export function EmptyState({ title, children, action }) {
  return (
    <div className="empty-state">
      <span className="empty-symbol">—</span>
      {title && <h3>{title}</h3>}
      <p>{children}</p>
      {action}
    </div>
  );
}
export function ErrorState({ error, message, retry }) {
  const e = presentError(error || { message });
  return (
    <div className="error-state" role="alert">
      <h3>{e.title}</h3>
      <p>{e.message}</p>
      {retry && (
        <Button variant="ghost" onClick={retry}>
          Reintentar
        </Button>
      )}
    </div>
  );
}
export function Alert({ children, tone = "warn" }) {
  return (
    <div className={"alert " + tone} role="status">
      {children}
    </div>
  );
}
export function ActivityStatus({ state, children }) {
  return (
    <div className="product-activity">
      <i className={"status-dot " + (state === "RUNNING" ? "good" : "neutral")} />
      <span>{children}</span>
    </div>
  );
}
export function LoadingState({ text = "Cargando información…" }) {
  return (
    <div className="loading-state" role="status">
      <span className="spinner" />
      {text}
    </div>
  );
}
export function Modal({ title, children, close, className = "", description, footer }) {
  const ref = useRef(),
    titleId = useId(),
    onClose = useRef(close);
  onClose.current = close;
  useEffect(() => {
    const before = document.activeElement,
      overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const focusable = () =>
      [
        ...ref.current.querySelectorAll(
          "button:not(:disabled),input:not(:disabled),select:not(:disabled),a[href],summary",
        ),
      ].filter((e) => e.getClientRects().length > 0);
    focusable()[0]?.focus();
    const key = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose.current();
      }
      if (e.key === "Tab") {
        const all = focusable(),
          first = all[0],
          last = all.at(-1);
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last?.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first?.focus();
        }
      }
    };
    document.addEventListener("keydown", key);
    return () => {
      document.body.style.overflow = overflow;
      document.removeEventListener("keydown", key);
      before?.focus();
    };
  }, []);
  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <section
        className={"modal " + className}
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <header className="modal-header">
          <div>
            <h2 id={titleId}>{title}</h2>
            {description && <p>{description}</p>}
          </div>
          <Button variant="icon ghost" aria-label="Cerrar" onClick={close}>
            <Icon name="close" />
          </Button>
        </header>
        <div className="modal-body">{children}</div>
        {footer&&<footer className="modal-footer">{footer}</footer>}
      </section>
    </div>
  );
}
export function ConfirmModal({
  title,
  children,
  close,
  onConfirm,
  confirmLabel = "Confirmar",
  loading,
  disabled,
}) {
  return (
    <Modal title={title} close={close}>
      {children}
      <div className="modal-actions">
        <Button variant="ghost" onClick={close}>
          Cancelar
        </Button>
        <Button
          variant="primary"
          loading={loading}
          disabled={disabled}
          onClick={onConfirm}
        >
          {confirmLabel}
        </Button>
      </div>
    </Modal>
  );
}
export function DataTable({
  headers,
  rows = [],
  empty = "Todavía no hay registros.",
  loading,
  error,
}) {
  if (loading) return <LoadingState />;
  if (error) return <ErrorState error={error} />;
  return rows.length ? (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            {headers.map((h) => (
              <th key={h} scope="col">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, index) =>
            React.cloneElement(
              r,
              { key: r.key || index },
              React.Children.map(r.props.children, (c, i) =>
                React.isValidElement(c)
                  ? React.cloneElement(c, { "data-label": headers[i] })
                  : c,
              ),
            ),
          )}
        </tbody>
      </table>
    </div>
  ) : (
    <EmptyState>{empty}</EmptyState>
  );
}
export function Pagination({ page, pages, setPage }) {
  return pages > 1 ? (
    <div className="pagination">
      <Button
        variant="ghost small"
        disabled={page <= 1}
        onClick={() => setPage(page - 1)}
      >
        Anterior
      </Button>
      <span>
        {page} de {pages}
      </span>
      <Button
        variant="ghost small"
        disabled={page >= pages}
        onClick={() => setPage(page + 1)}
      >
        Siguiente
      </Button>
    </div>
  ) : null;
}
export function BadgeGroup({ children }) {
  return <div className="badge-group">{children}</div>;
}
