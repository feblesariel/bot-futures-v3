import ContractLink from './contract-link';
import React from "react";
import {
  pnlTone,
  money,
  signedMoney,
  price,
  percent,
  status,
  num,
  quantity,
  formatR,
  formatDuration,
  formatEntryReason,
  positionManagement,
  positionExcursion,
} from "../format";
import { Modal, MetricCard as Metric, Badge, DataTimestamp, EventTimestamp, Button, Alert } from "./ui";
import {paperReviewDescription} from './paper-review';
import { positionTimelineEvents } from '../position-timeline.mjs';
import { CommissionLine, commissionSummary } from "./commissions";

const available = (value, formatter) =>
  value == null || value === "" ? "No disponible" : formatter(value);
const tone = pnlTone;
function DetailFields({ fields }) {
  return (
    <dl className="position-fields">
      {fields.map(([label, value, help, className]) => (
        <div key={label} className={className}>
          <dt title={help}>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function PositionExcursion({ position }) {
  const e = positionExcursion(position);
  const r = value => value == null ? "—" : `${value > 0 ? "+" : value < 0 ? "−" : ""}${num(Math.abs(value), 2, 2)} R`;
  return (
    <section className="position-excursion" aria-label="Evolución de la operación">
      <h3>Evolución</h3>
      <dl>
        {[
          ["MFE", e.mfeR, e.mfeAmount, "Máximo avance favorable observado por el bot desde la entrada."],
          ["MAE", e.maeR, e.maeAmount, "Máximo movimiento adverso observado por el bot desde la entrada; se muestra con signo negativo."],
        ].map(([label, value, amount, help]) => (
          <div key={label}>
            <dt title={help}>{label}</dt>
            <dd>
              <strong className={pnlTone(value)}>{r(value)}</strong>
              {amount != null && <small title="Excursión bruta registrada por el backend. No es PnL realizado ni incluye comisiones o funding.">{signedMoney(amount, position.settlementAsset)}</small>}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function EntryExplanation({ position }) {
  const context = position.entryContext || position.thesis || {},
    entry = context.opportunity;
  const raw = Array.isArray(entry?.reasons)
    ? entry.reasons
    : entry?.reasons?.items || [];
  const reasons = raw.map(formatEntryReason).filter(Boolean);
  return (
    <section className="position-section entry-explanation">
      <h3>Por qué entró</h3>
      <p className="entry-context">
        {status(position.strategy)}
        {entry?.regime && <span>{status(entry.regime)} · Confianza {num(entry.regimeConfidence)} / 100</span>}
        {entry?.score != null && (
          <span>
            Puntuación <b>{num(entry.score)} / 100</b>
          </span>
        )}
      </p>
      {reasons.length ? (
        <ul className="entry-reasons">
          {reasons.slice(0, 3).map((reason, index) => (
            <li key={index}>
              <span aria-hidden="true">✓</span> {reason}
            </li>
          ))}
        </ul>
      ) : (
        <p className="hint">
          Razones de entrada no disponibles en este registro.
        </p>
      )}
    </section>
  );
}
export function ManagementBadges({ management, empty = false }) {
  const partial = management?.partial?.state === "COMPLETED",
    breakEven = management?.breakEven?.state === "ACTIVE",
    trailing = management?.trailing?.state === "ACTIVE";
  if (!partial && !breakEven && !trailing) return empty ? <span className="hint">—</span> : null;
  return (
    <div className="position-management-badges" aria-label="Gestión de la posición">
      {partial && (
        <span className="position-management-item position-management-partial">
          Parcial{" "}
          {management.partial.actualPct != null
            ? management.partial.actualPct < 1 ? "<1%" : `${num(management.partial.actualPct, 0)}%`
            : "ejecutado"}
        </span>
      )}
      {breakEven && (
        <span className="position-management-item position-management-active">
          <span className="position-management-check" aria-hidden="true">✓</span>
          BE aplicado
        </span>
      )}
      {trailing && (
        <span className="position-management-item position-management-active">
          <span className="position-management-check" aria-hidden="true">✓</span>
          Trailing activo
        </span>
      )}
    </div>
  );
}
function AutomaticManagement({ position }) {
  const m = positionManagement(position);
  if (!position.managementState) return <p className="hint">Gestión histórica no disponible.</p>;
  const state = (value, trigger) =>
    ({
      COMPLETED: "✓ Realizado",
      ACTIVE: "✓ Activo",
      ACTIVATED: "✓ Se activó",
      PENDING:
        position.status === "CLOSED"
          ? "No activado"
          : trigger != null
            ? `Pendiente · desde ${formatR(trigger)}`
            : "Pendiente",
      TRIGGERED: "Ejecutado",
      NOT_TRIGGERED: "No activado",
      ELIGIBLE_IF_BELOW_0_25R: "Plazo cumplido · evalúa condición",
      NOT_CONFIGURED: "No configurado",
    })[value] || "No disponible";
  return (
    <section className="position-section">
      <h3>Gestión automática</h3>
      <dl className="management-strip">
        {[
          ["Parcial", <>{state(m.partial?.state, m.partial?.triggerR)}{m.partial?.state === "COMPLETED" &&
            <small className="management-execution">{m.partial.actualPct != null && `${num(m.partial.actualPct, 0)}% · `}{m.partial.actualQuantity != null ? `${quantity(m.partial.actualQuantity, position.stepSize)} ejecutados` : "Cantidad no disponible"}</small>}</>],
          ["Punto de equilibrio", m.breakEven?.state === "PENDING" && position.exitState?.breakEven?.eligible === true ? "Elegible · pendiente de aplicación" : state(m.breakEven?.state, m.breakEven?.triggerR)],
          ["Protección dinámica", state(m.trailing?.state, m.trailing?.triggerR)],
          [
            "Cierre por tiempo",
            `${state(m.timeStop?.state)}${m.timeStop?.hours != null ? ` · ${num(m.timeStop.hours)} h` : ""}`,
          ],
        ].map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {position.exitPolicy?.mode === "PARTIAL_RUNNER" && (
        <p className="hint">
          Protección dinámica tras la salida parcial. El TP es un límite de
          seguridad.
        </p>
      )}
      {m.timeStop?.state === "NOT_TRIGGERED" && (
        <p className="hint">Posición cerrada antes de activar el cierre por tiempo.</p>
      )}
    </section>
  );
}
const titles = {
  OPPORTUNITY_DETECTED: "Tesis detectada",
  OPPORTUNITY_CONFIRMED: "Trigger confirmado",
  POSITION_OPENED: "Abrió",
  PARTIAL_EXIT: "Cerró un parcial",
  BREAK_EVEN_ACTIVATED: "Movió la protección al punto de equilibrio",
  TRAILING_ACTIVATED: "Protección dinámica activada",
  STOP_MOVED: "Stop actualizado",
  FUNDING_APPLIED: "Funding aplicado",
  TIME_STOP_TRIGGERED: "Cierre por tiempo",
  TAKE_PROFIT: "Objetivo de beneficio",
  STOP_LOSS: "Límite de pérdida",
  TRAILING_STOP: "Protección dinámica",
  BREAK_EVEN_CLOSE: "Cierre en el punto de equilibrio",
  MANUAL_CLOSE: "Cierre manual",
  MANUAL_BINANCE_CLOSE: "Cierre manual en Binance",
  MANUAL_BINANCE_PARTIAL: "Reducción manual en Binance",
  POSITION_CLOSED: "Posición cerrada",
  RECOVERY_RECONCILIATION: "Estado recuperado y verificado",
};
function PositionTimeline({ position, pending }) {
  const events = positionTimelineEvents(position.managementTimeline).filter(event => titles[event.type]);
  const cash = (value) =>
      available(value, (v) => signedMoney(v, position.settlementAsset)),
    level = (value) => available(value, (v) => price(v, position.tickSize));
  const text = (event) => {
    const d = event.data || {};
    if(event.type === "OPPORTUNITY_DETECTED") return status(position.strategy);
    if(event.type === "OPPORTUNITY_CONFIRMED") return "La señal superó la confirmación configurada.";
    if (event.type === "POSITION_OPENED")
      return `Entrada ${level(d.entryPrice)}`;
    if (["PARTIAL_EXIT", "MANUAL_BINANCE_PARTIAL"].includes(event.type))
      return `${d.percentage == null ? "Parcial" : percent(d.percentage)}${d.triggerR != null ? ` al alcanzar ${formatR(d.triggerR)}` : ""} · ${d.netPnl == null ? `PnL por precio ${cash(d.grossPnl)} · comisión por valorar` : `${cash(d.netPnl)} realizados`}`;
    if (
      ["BREAK_EVEN_ACTIVATED", "TRAILING_ACTIVATED", "STOP_MOVED"].includes(
        event.type,
      )
    )
      return `${level(d.previousStop)} → ${level(d.newStop)}`;
    if (event.type === "FUNDING_APPLIED")
      return available(d.amount, (v) =>
        signedMoney(v, d.asset || position.settlementAsset),
      );
    if (event.type === "RECOVERY_RECONCILIATION")
      return "V3 recuperó y verificó el estado de la posición.";
    return `Salida ${level(d.exitPrice ?? d.price)} · ${pending ? "Neto pendiente de valoración" : cash(d.netPnl)}`;
  };
  return events.length ? (
    <ol className="position-timeline">
      {events.map((event) => (
        <li key={event.id}>
          <EventTimestamp timestamp={event.at} compact />
          <div className="timeline-event">
            <h4>
              {String(event.reason || "").startsWith("SAFETY_FLATTEN")
                ? "Cierre de seguridad"
                : event.type === "POSITION_OPENED"
                  ? `Abrió ${position.side}`
                  : titles[event.type]}
            </h4>
            <p className={pnlTone(event.data?.netPnl ?? (event.type==="FUNDING_APPLIED"?event.data?.amount:null))}>{text(event)}</p>
          </div>
        </li>
      ))}
    </ol>
  ) : (
    <p className="hint">
      No hay eventos de gestión confirmados en este registro.
    </p>
  );
}
export default function PositionDetail({ position, close, onReview }) {
  const closed = position.status === "CLOSED",
    external =
      position.external ||
      position.managedByBot === false ||
      position.strategy === "IMPORTED";
  const asset = position.settlementAsset,
    initial = position.initialExposure || position.historicalSize || {},
    current = position.currentExposure || {};
  const realized = position.realizedResult || {
    netPnl: position.netPnl,
    grossPnl: position.grossPnl,
    commissions: position.fees,
    funding: position.funding,
  };
  const accounting = position.thesis?.commissionAccounting;
  const pending = ["PENDING", "FILL_UNKNOWN"].includes(
    accounting?.status || realized.commissionValuationStatus,
  );
  const summary = commissionSummary(
    realized.commissionSummary,
    realized.commissions,
    accounting?.feesNative ||
      realized.nativeFees ||
      realized.nativeCommissions ||
      [],
    pending,
    asset,
  );
  const duration =
    position.openedAt && (closed ? position.closedAt : true)
      ? (new Date(closed ? position.closedAt : Date.now()) -
          new Date(position.openedAt)) /
        1000
      : null;
  const unrealized = position.unrealizedResult?.pnl ?? position.unrealizedPnl;
  const accumulated = position.unrealizedResult?.accumulatedNetPnl;
  const result = closed ? realized.netPnl : (accumulated ?? unrealized);
  const resultPending = closed && pending;
  const cash = (value) => available(value, (v) => money(v, asset)),
    level = (value) => available(value, (v) => price(v, position.tickSize)),
    qty = (value) => available(value, (v) => quantity(v, position.stepSize));
  const risk = position.riskEvolution || {},
    stop = position.stopEvolution || {};
  const changed = (a, b) => a != null && b != null && Number(a) !== Number(b);
  const sameMargin =
    (current.notional ?? position.notional) != null &&
    (current.margin ?? position.margin) != null &&
    Number(current.notional ?? position.notional) ===
      Number(current.margin ?? position.margin);
  const exposureChanges = !closed
    ? [
        ["Cantidad", initial.quantity, current.quantity, qty],
        ["Margen", initial.margin, current.margin, cash],
        ["Riesgo", risk.initialRiskUsd, risk.currentRiskUsd, cash],
      ].filter(([, a, b]) => changed(a, b))
    : [];
  const safety =
    String(position.closeReason || "").startsWith("SAFETY_FLATTEN") ||
    position.closeReason === "PROTECTION_FAILED";
  const main = closed
    ? [
        [
          "Entrada → Salida",
          `${level(initial.entryPrice ?? position.entryPrice)} → ${level(position.historicalSize?.averageExitPrice ?? position.exitPrice)}`,
        ],
        ["Cantidad inicial", qty(initial.quantity ?? position.quantity)],
        ["Comisiones", <CommissionLine summary={summary} />],
        ["Funding", available(realized.funding, (v) => signedMoney(v, asset)), undefined, pnlTone(realized.funding)],
      ]
    : [
        ["Entrada", level(initial.entryPrice ?? position.entryPrice)],
        [
          position.mode === "LIVE" ? "Actual · marca Binance" : "Actual",
          level(position.markPrice ?? position.currentPrice),
        ],
        [
          sameMargin ? "Tamaño / Margen" : "Tamaño actual",
          cash(current.notional ?? position.notional),
        ],
        ...(sameMargin
          ? []
          : [["Margen", cash(current.margin ?? position.margin)]]),
        [
          "Protección",
          <span className="protection-pair">
            <span>
              <small>SL</small>{" "}
              {level(
                current.stopPrice ??
                  stop.currentStop ??
                  position.currentStop ??
                  position.stopPrice,
              )}
            </span>
            <span>
              <small>TP</small>{" "}
              {level(current.targetPrice ?? position.targetPrice)}
            </span>
          </span>,
          undefined,
          "position-protection",
        ],
        ["Riesgo actual", cash(risk.currentRiskUsd ?? position.plannedRiskUsd)],
      ];
  return (
    <Modal title={<ContractLink symbol={position.symbol} />} className="position-detail" close={close}>
      <header className="position-identity">
        <Badge size="sm" tone={position.side === "LONG" ? "good" : "danger"}>
          {position.side}
        </Badge>
        <span>
          {external ? "Externa · sólo lectura" : status(position.strategy)}
        </span>
        <span>
          {position.mode} · {asset}
        </span>
        <span className="position-state" data-state={position.status}>
          {status(position.status)}
        </span>
      </header>
      <DataTimestamp timestamp={position.asOf} />
      {!closed&&position.mode==='PAPER'&&position.exitState?.recovery?.status==='MANUAL_REVIEW_REQUIRED'&&<Alert>
        <strong>Revisión requerida después de una desconexión</strong><p>{paperReviewDescription}</p>
        {onReview&&<Button variant="primary" onClick={onReview}>Resolver revisión</Button>}
      </Alert>}
      <div className="position-headline metrics">
        <Metric
          label={
            closed
              ? "Resultado final"
              : accumulated != null
                ? "Resultado total"
                : "Flotante actual"
          }
          value={
            resultPending
              ? "Pendiente"
              : available(result, (v) => signedMoney(v, asset))
          }
          sub={resultPending ? "Comisión nativa por valorar" : undefined}
          tone={resultPending ? "" : tone(result)}
        />
        {!external && (
          <Metric
            label={closed ? "Resultado R" : "R actual"}
            value={
              closed && pending
                ? "Pendiente"
                : formatR(closed ? position.realizedR : position.currentR)
            }
          />
        )}
        <Metric label="Duración" value={formatDuration(duration)} />
      </div>
      {!external && <PositionExcursion position={position} />}
      {closed && (
        <div
          className={
            safety ? "position-close-reason safety" : "position-close-reason"
          }
        >
          <b>{safety ? "Cierre de seguridad" : "Motivo de cierre"}</b>
          <p>
            {position.closeReason === "SAFETY_FLATTEN_PROTECTION_UNCONFIRMED"
              ? "No se pudo confirmar la protección en Binance y V3 cerró la posición para evitar exposición sin Stop."
              : status(position.closeReason)}
          </p>
          {position.closeReason === 'MANUAL_BINANCE_CLOSE' && <small>Origen del cierre: Binance externo/manual</small>}
        </div>
      )}
      <section className="position-section">
        <h3>{closed ? "Operación cerrada" : "Posición"}</h3>
        <DetailFields fields={[...main,
          ["Apalancamiento", available(initial.leverage ?? position.leverage, v => `${v}×`)],
          ...(!closed ? [[positionManagement(position)?.partial?.state === "COMPLETED" ? "Cantidad restante" : "Cantidad actual", qty(current.quantity ?? position.remainingQuantity ?? position.quantity)]] : []),
          ...(closed || changed(initial.notional,current.notional ?? position.notional) ? [["Nocional inicial", cash(initial.notional ?? position.notional)]] : []),
          ...(closed || changed(initial.margin,current.margin ?? position.margin) ? [["Margen inicial", cash(initial.margin ?? position.margin)]] : []),
          ["Riesgo inicial", cash(risk.initialRiskUsd ?? position.initialRiskUsd)],
          ["Riesgo inicial %", available(position.thesis?.postFillRisk?.actualRiskPct ?? position.thesis?.allocation?.sizing?.effectiveRiskPct ?? position.entryContext?.postFillRisk?.actualRiskPct, v => `${Number(v).toLocaleString("es-AR",{maximumFractionDigits:2})}%`)],
          ["R:R inicial", available(position.thesis?.opportunity?.expectedRR ?? position.entryContext?.opportunity?.expectedRR, v => `${Number(v).toLocaleString("es-AR",{maximumFractionDigits:2})} R`)],
          ...(!closed ? [["Funding acumulado", available(realized.funding, v => signedMoney(v, asset)), undefined, pnlTone(realized.funding)]] : []),
          ["Stop inicial", level(stop.initialStop ?? position.stopPrice)],
          ...(closed ? [["Último stop",level(stop.currentStop ?? position.currentStop ?? position.stopPrice)],["Target",level(position.targetPrice)]] : []),
          ["Distancia al stop inicial", Number(position.entryPrice) > 0 && position.stopPrice != null ? `${(Math.abs(Number(position.entryPrice)-Number(position.stopPrice))/Number(position.entryPrice)*100).toLocaleString("es-AR",{maximumFractionDigits:2})}%` : "—"],
          ["Slippage de entrada", available(position.actualSlippagePct, v => `${Number(v).toLocaleString("es-AR",{maximumFractionDigits:4})}%`)],
        ]} />
        {external && (
          <p className="hint">
            Posición externa a V3. No se administra ni se incluye en sus
            resultados.
          </p>
        )}
      </section>
      {!external && (
        <>
          {exposureChanges.length > 0 && (
            <section className="position-section exposure-changes">
              <h3>Inicial → Actual</h3>
              <DetailFields
                fields={exposureChanges.map(([label, a, b, format]) => [
                  label,
                  `${format(a)} → ${format(b)}`,
                ])}
              />
              {position.managementState?.partial?.state === "COMPLETED" && (
                <p className="hint">
                  Se cerró automáticamente{" "}
                  {position.managementState.partial.actualPct != null
                    ? `el ${percent(position.managementState.partial.actualPct)}`
                    : "un parcial"}
                  {position.managementState.partial.triggerR != null
                    ? ` al alcanzar ${formatR(position.managementState.partial.triggerR)}`
                    : ""}
                  .
                </p>
              )}
            </section>
          )}
          <AutomaticManagement position={position} />
          <section className="position-section">
            <h3>Qué fue haciendo</h3>
            <PositionTimeline position={position} pending={pending} />
          </section>
          {!closed && (
            <section className="position-section position-costs">
              <h3>Comisiones</h3>
              <CommissionLine summary={summary} />
            </section>
          )}
          <EntryExplanation position={position} />
        </>
      )}
    </Modal>
  );
}
